/**
 * Server-only CoinGecko onchain client for the live-mint route.
 *
 * Written from the public CoinGecko API docs (docs.coingecko.com):
 * - GET /onchain/networks/solana/tokens/{address}
 * - GET /onchain/networks/solana/tokens/{token_address}/pools
 *     (sort=h24_volume_usd_desc, include=base_token,quote_token,dex)
 * - GET /onchain/networks/solana/pools/{pool_address}/ohlcv/day
 *     (aggregate=1, currency=usd, token=<mint> so closes are the mint's,
 *      include_empty_intervals=true; ohlcv_list rows are
 *      [timestamp, open, high, low, close, volume])
 *
 * Canonical methodology (docs/methodology.md), identical to the bundled
 * snapshot: at most 10 candidate pools from that h24 listing, keeping only
 * pools where the mint is base or quote; material pools are the smallest
 * descending-30-day-volume set first reaching >=95% of candidate volume,
 * and only material pools are stored (non-material candidates are named in
 * provenance exclusions). A returned 0 is a zero-volume day with no close;
 * an absent candle is missing (null). The token aggregate day is null when
 * any material pool is missing that day — never a partial sum. (The partial-
 * sum-and-flag rule in lib/calc.ts aggregatePools applies only when a user
 * deselects pools in the app.) The aggregate close is the largest material
 * pool's close, kept only when that pool's OHLCV meta contains the mint and
 * its most recent candle is within 25% of the token price at capture.
 *
 * Base: https://pro-api.coingecko.com/api/v3, header x-cg-pro-api-key.
 * The key is read by the route from the server environment, passed in,
 * sent only as that header, and never logged or put in a URL.
 *
 * Fail-closed rules: any upstream failure (including one pool's OHLCV)
 * aborts the request instead of silently understating volume; fewer than
 * 20 valid closed days is an error, not a partial snapshot; 429 is passed
 * through without retries.
 *
 * Exercised against the live API in production on 2026-12-12 (a live ORCA
 * mint lookup returned the same closed window and verdict as the snapshot).
 * Parsers stay pure and fixture-tested; upstream field drift remains a risk,
 * so unexpected shapes fail closed rather than being guessed at.
 */

import { MIN_VALID_DAYS } from "./calc";
import type { DailyPoint, PoolSeries, TokenSnapshot } from "./types";

export const COINGECKO_BASE = "https://pro-api.coingecko.com/api/v3";
export const WINDOW_DAYS = 30;
export const MAX_POOLS_FETCHED = 10;
export const MATERIAL_SHARE_PCT = 95;
export const CACHE_TTL_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 10_000;
/** Whole-lookup deadline, so sequential calls cannot stack 10s timeouts. */
export const OVERALL_DEADLINE_MS = 25_000;
export const MAX_CACHE_ENTRIES = 50;
const CONCURRENCY = 4;

/** Solana base58 address: 32-44 chars, no 0 O I l. */
export const SOLANA_MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidSolanaMint(value: unknown): value is string {
  return typeof value === "string" && SOLANA_MINT_RE.test(value);
}

export class CoinGeckoError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;
  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "CoinGeckoError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** The `days` closed UTC calendar dates ending yesterday, ascending. */
export function closedUtcDates(now: Date = new Date(), days = WINDOW_DAYS): string[] {
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const out: string[] = [];
  for (let i = days; i >= 1; i -= 1) {
    out.push(new Date(todayUtc - i * 86_400_000).toISOString().slice(0, 10));
  }
  return out;
}

// ---------- pure parsers (fixture-tested) ----------

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function toFinite(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toStringOr(v: unknown, fallback: string): string {
  return typeof v === "string" && v.trim() !== "" ? v : fallback;
}

/** Capture-time rounding, as in the snapshot: cents, 8dp closes, 4dp shares. */
function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function usd(value: number): string {
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export interface ParsedToken {
  symbol: string;
  name: string;
  priceUsd: number | null;
  /** Token record's h24 DEX volume, for the capture-time coverage check only. */
  volume24hUsd: number | null;
}

export function parseTokenResponse(json: unknown, mint: string): ParsedToken {
  const data = isRecord(json) ? json.data : null;
  const attrs = isRecord(data) && isRecord(data.attributes) ? data.attributes : null;
  if (!attrs) {
    throw new CoinGeckoError(502, "upstream_shape", "CoinGecko token response had no usable attributes.");
  }
  const price = toFinite(attrs.price_usd);
  const h24 = isRecord(attrs.volume_usd) ? toFinite(attrs.volume_usd.h24) : null;
  return {
    symbol: toStringOr(attrs.symbol, mint.slice(0, 6)),
    name: toStringOr(attrs.name, "Unknown token"),
    priceUsd: price !== null && price > 0 ? price : null,
    volume24hUsd: h24 !== null && h24 >= 0 ? h24 : null,
  };
}

export interface PoolCandidate {
  address: string;
  dex: string;
  name: string;
  volume24hUsd: number | null;
  reserveUsd: number | null;
}

/**
 * Candidate pools from the h24_volume_usd_desc listing, in listing order.
 * When `mint` is given, only pools where the mint is actually the base or
 * quote token are kept; a pool whose sides cannot be read is not assumed
 * to contain the mint.
 */
export function parsePoolsResponse(json: unknown, mint?: string): PoolCandidate[] {
  if (!isRecord(json) || !Array.isArray(json.data)) {
    throw new CoinGeckoError(502, "upstream_shape", "CoinGecko pools response had no pool list.");
  }
  // DEX display names and token addresses from `include`, when present.
  const dexNames = new Map<string, string>();
  const includedAddresses = new Map<string, string>();
  if (Array.isArray(json.included)) {
    for (const item of json.included) {
      if (!isRecord(item) || typeof item.id !== "string" || !isRecord(item.attributes)) continue;
      if (item.type === "dex") dexNames.set(item.id, toStringOr(item.attributes.name, item.id));
      if (typeof item.attributes.address === "string") {
        includedAddresses.set(item.id, item.attributes.address);
      }
    }
  }

  const relationshipId = (rel: Record<string, unknown> | null, key: string): string | null => {
    const node = rel && isRecord(rel[key]) ? rel[key] : null;
    const data = node && isRecord(node.data) ? node.data : null;
    return data && typeof data.id === "string" ? data.id : null;
  };
  const sideAddress = (rel: Record<string, unknown> | null, key: string): string | null => {
    const id = relationshipId(rel, key);
    if (!id) return null;
    // Relationship ids look like "solana_<mint>"; `include` can confirm it.
    return includedAddresses.get(id) ?? id.replace(/^solana_/, "");
  };

  const seen = new Set<string>();
  const pools: PoolCandidate[] = [];
  for (const item of json.data) {
    if (!isRecord(item) || !isRecord(item.attributes)) continue;
    const attrs = item.attributes;
    const address = typeof attrs.address === "string" ? attrs.address : "";
    if (!isValidSolanaMint(address) || seen.has(address)) continue;
    const rel = isRecord(item.relationships) ? item.relationships : null;
    if (mint !== undefined) {
      const sides = [sideAddress(rel, "base_token"), sideAddress(rel, "quote_token")];
      if (!sides.includes(mint)) continue;
    }
    seen.add(address);

    const dexId = relationshipId(rel, "dex") ?? "unknown-dex";
    const volume = isRecord(attrs.volume_usd) ? toFinite(attrs.volume_usd.h24) : null;
    pools.push({
      address,
      dex: dexNames.get(dexId) ?? dexId,
      name: toStringOr(attrs.name, address.slice(0, 8)),
      volume24hUsd: volume !== null && volume >= 0 ? volume : null,
      reserveUsd: toFinite(attrs.reserve_in_usd),
    });
  }
  return pools;
}

/**
 * Map a pool OHLCV response onto the closed-day window.
 *
 * The request sets include_empty_intervals=true, so per the docs a returned
 * `volume = 0` is a no-swap interval whose OHLC is the carried-forward
 * previous close. Therefore:
 * - a returned 0 is a zero-volume day with NO close;
 * - an absent candle is missing (null), never imputed and never zero;
 * - only candles opening at 00:00 UTC count; any other candle is ignored
 *   rather than shifted into a day. The open current day and anything
 *   older than the window are dropped from `daily`.
 * - invalid/negative volume stays null, and duplicate dates are ambiguous
 *   and become null rather than picking a winner.
 * - `closeUsd` is kept only when the response `meta` actually contains the
 *   requested mint as base or quote; otherwise no close is kept for the pool.
 *
 * `latestCloseUsd` is the close of the most recent returned daily candle
 * (which may be the still-open current day). It is used only for the 25%
 * orientation/price sanity gate on the aggregate close, never as window data.
 */
export interface ParsedPoolOhlcv {
  daily: DailyPoint[];
  /** Response meta actually contains the requested mint. */
  oriented: boolean;
  latestCloseUsd: number | null;
}

export function parsePoolOhlcvDetailed(
  json: unknown,
  dates: string[],
  opts: { requestedToken?: string } = {},
): ParsedPoolOhlcv {
  const data = isRecord(json) ? json.data : null;
  const attrs = isRecord(data) && isRecord(data.attributes) ? data.attributes : null;
  const list = attrs && Array.isArray(attrs.ohlcv_list) ? attrs.ohlcv_list : null;
  if (!list) {
    throw new CoinGeckoError(502, "upstream_shape", "CoinGecko OHLCV response had no ohlcv_list.");
  }

  const meta = isRecord(json) && isRecord(json.meta) ? json.meta : null;
  const metaAddresses = meta
    ? [meta.base, meta.quote].filter(isRecord).map((t) => t.address)
    : [];
  const oriented = Boolean(
    opts.requestedToken && metaAddresses.includes(opts.requestedToken),
  );

  const candles = new Map<string, { volume: number | null; close: number | null } | "duplicate">();
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const ts = toFinite(row[0]);
    if (ts === null || ts <= 0) continue;
    const opened = new Date(ts * 1000);
    if (
      Number.isNaN(opened.getTime()) ||
      opened.getUTCHours() !== 0 ||
      opened.getUTCMinutes() !== 0 ||
      opened.getUTCSeconds() !== 0 ||
      opened.getUTCMilliseconds() !== 0
    ) {
      continue; // daily candles must open at 00:00 UTC
    }
    const date = opened.toISOString().slice(0, 10);
    if (candles.has(date)) {
      candles.set(date, "duplicate");
      continue;
    }
    candles.set(date, { volume: toFinite(row[5]), close: toFinite(row[4]) });
  }

  const latestDate = [...candles.keys()].sort().at(-1);
  const latest = latestDate ? candles.get(latestDate) : undefined;
  const latestCloseUsd =
    latest && latest !== "duplicate" && latest.close !== null && latest.close > 0
      ? latest.close
      : null;

  const daily = dates.map((date): DailyPoint => {
    const candle = candles.get(date);
    if (!candle || candle === "duplicate" || candle.volume === null || candle.volume < 0) {
      return { date, volumeUsd: null, closeUsd: null };
    }
    const volumeUsd = roundTo(candle.volume, 2);
    const close =
      oriented && volumeUsd > 0 && candle.close !== null && candle.close > 0
        ? roundTo(candle.close, 8)
        : null;
    return { date, volumeUsd, closeUsd: close !== null && close > 0 ? close : null };
  });

  return { daily, oriented, latestCloseUsd };
}

export function parsePoolOhlcv(
  json: unknown,
  dates: string[],
  opts: { requestedToken?: string } = {},
): DailyPoint[] {
  return parsePoolOhlcvDetailed(json, dates, opts).daily;
}

// ---------- fetching ----------

type FetchFn = typeof fetch;

async function fetchJson(
  path: string,
  apiKey: string,
  fetchFn: FetchFn,
  deadlineAtMs: number,
): Promise<unknown> {
  const remaining = deadlineAtMs - Date.now();
  if (remaining <= 0) {
    throw new CoinGeckoError(504, "upstream_timeout", "CoinGecko lookup did not finish in time.");
  }
  const controller = new AbortController();
  // The timer stays armed through body parsing: a response whose headers
  // arrive but whose JSON stalls must time out too.
  const timer = setTimeout(() => controller.abort(), Math.min(TIMEOUT_MS, remaining));
  const timedOut = (err: unknown) => err instanceof Error && err.name === "AbortError";
  try {
    let res: Response;
    try {
      res = await fetchFn(`${COINGECKO_BASE}${path}`, {
        headers: { accept: "application/json", "x-cg-pro-api-key": apiKey },
        redirect: "manual",
        cache: "no-store",
        signal: controller.signal,
      });
    } catch (err) {
      if (timedOut(err)) {
        throw new CoinGeckoError(504, "upstream_timeout", "CoinGecko did not respond in time.");
      }
      throw new CoinGeckoError(502, "upstream_unreachable", "CoinGecko could not be reached.");
    }
    if (res.status === 429) {
      throw new CoinGeckoError(429, "rate_limited", "CoinGecko rate limit reached. Try again later; no retry was attempted.");
    }
    if (res.status === 404) {
      throw new CoinGeckoError(404, "not_found", "CoinGecko has no onchain data for this mint or pool.");
    }
    if (!res.ok) {
      // Includes redirects (manual) and auth failures. Upstream body is
      // deliberately not echoed.
      throw new CoinGeckoError(502, "upstream_error", `CoinGecko request failed (HTTP ${res.status}).`);
    }
    try {
      return await res.json();
    } catch (err) {
      if (timedOut(err)) {
        throw new CoinGeckoError(504, "upstream_timeout", "CoinGecko did not finish responding in time.");
      }
      throw new CoinGeckoError(502, "upstream_shape", "CoinGecko returned non-JSON data.");
    }
  } finally {
    clearTimeout(timer);
  }
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next;
        next += 1;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

export interface FetchOptions {
  fetchFn?: FetchFn;
  now?: Date;
  /** Whole-lookup deadline override (tests); default OVERALL_DEADLINE_MS. */
  deadlineMs?: number;
}

export async function fetchTokenSnapshot(
  mint: string,
  apiKey: string,
  opts: FetchOptions = {},
): Promise<{ token: TokenSnapshot; capturedAt: string }> {
  if (typeof window !== "undefined") {
    throw new Error("coingecko-server must never run in the browser.");
  }
  const fetchFn = opts.fetchFn ?? fetch;
  const now = opts.now ?? new Date();
  const capturedAt = now.toISOString();
  const dates = closedUtcDates(now);
  const deadlineAtMs = Date.now() + (opts.deadlineMs ?? OVERALL_DEADLINE_MS);
  const enc = encodeURIComponent;

  const tokenPath = `/onchain/networks/solana/tokens/${enc(mint)}`;
  const poolsPath =
    `${tokenPath}/pools?include=base_token,quote_token,dex&page=1&sort=h24_volume_usd_desc`;
  const parsed = parseTokenResponse(await fetchJson(tokenPath, apiKey, fetchFn, deadlineAtMs), mint);
  // Candidates: at most 10 pools, in the listing's h24_volume_usd_desc order,
  // keeping only pools where the mint is actually base or quote.
  const candidates = parsePoolsResponse(
    await fetchJson(poolsPath, apiKey, fetchFn, deadlineAtMs),
    mint,
  ).slice(0, MAX_POOLS_FETCHED);
  if (candidates.length === 0) {
    throw new CoinGeckoError(422, "insufficient_data", "CoinGecko lists no usable Solana DEX pools for this mint.", {
      daysWithVolume: 0,
      closedDays: dates.length,
      missingDays: dates,
    });
  }

  // One candidate failing aborts everything: a silently dropped pool would
  // understate volume and could flip a verdict.
  const series = await mapLimit(candidates, CONCURRENCY, async (pool) => {
    const path =
      `/onchain/networks/solana/pools/${enc(pool.address)}/ohlcv/day` +
      `?aggregate=1&limit=35&currency=usd&token=${enc(mint)}&include_empty_intervals=true`;
    const ohlcv = parsePoolOhlcvDetailed(await fetchJson(path, apiKey, fetchFn, deadlineAtMs), dates, {
      requestedToken: mint,
    });
    return {
      pool,
      ...ohlcv,
      volume30dUsd: roundTo(
        ohlcv.daily.reduce((sum, d) => sum + (d.volumeUsd ?? 0), 0),
        2,
      ),
    };
  });

  const candidateTotalUsd = roundTo(
    series.reduce((sum, c) => sum + c.volume30dUsd, 0),
    2,
  );
  if (candidateTotalUsd <= 0) {
    throw new CoinGeckoError(
      422,
      "insufficient_data",
      "Candidate pools report no usable DEX volume in the 30 closed UTC days, so no participation capacity can be derived.",
      { daysWithVolume: 0, closedDays: dates.length, windowStart: dates[0], windowEnd: dates[dates.length - 1] },
    );
  }

  // Material pools: the smallest set, in descending 30-day volume, whose
  // cumulative volume first reaches >=95% of candidate 30-day volume.
  const ranked = [...series].sort((a, b) => b.volume30dUsd - a.volume30dUsd);
  const material: typeof ranked = [];
  let cumulativeUsd = 0;
  for (const candidate of ranked) {
    if ((cumulativeUsd / candidateTotalUsd) * 100 >= MATERIAL_SHARE_PCT) break;
    material.push(candidate);
    cumulativeUsd += candidate.volume30dUsd;
  }
  const materialSharePct = roundTo((cumulativeUsd / candidateTotalUsd) * 100, 4);

  const pools: PoolSeries[] = material.map(({ pool, daily, volume30dUsd }) => ({
    address: pool.address,
    dex: pool.dex,
    name: pool.name,
    daily,
    volume30dUsd,
    // Share of candidate volume, so material shares sum to materialSharePct
    // (within 4dp rounding), not to 100%.
    sharePct: roundTo((volume30dUsd / candidateTotalUsd) * 100, 4),
    missingDays: daily.filter((d) => d.volumeUsd === null).map((d) => d.date),
  }));

  // Aggregate close: the largest material pool only, and only when its meta
  // contains the mint and its most recent candle is within 25% of the token
  // price at capture. Never volume-weighted.
  const primary = material[0];
  const closeOk = Boolean(
    primary.oriented &&
      parsed.priceUsd !== null &&
      primary.latestCloseUsd !== null &&
      Math.abs(primary.latestCloseUsd / parsed.priceUsd - 1) <= 0.25,
  );

  // A day is null if ANY material pool is missing it: a partial sum would
  // silently understate volume. Returned zeros are real zero-volume days.
  const daily: DailyPoint[] = dates.map((date, i) => {
    const values = material.map((m) => m.daily[i].volumeUsd);
    if (values.some((v) => v === null)) {
      return { date, volumeUsd: null, closeUsd: null };
    }
    return {
      date,
      volumeUsd: roundTo(values.reduce((sum: number, v) => sum + (v ?? 0), 0), 2),
      closeUsd: closeOk ? (primary.daily[i].closeUsd ?? null) : null,
    };
  });
  const missingDays = daily.filter((d) => d.volumeUsd === null).map((d) => d.date);
  const daysWithVolume = dates.length - missingDays.length;
  if (daysWithVolume < MIN_VALID_DAYS) {
    throw new CoinGeckoError(
      422,
      "insufficient_data",
      `Only ${daysWithVolume} of ${dates.length} closed UTC days have usable DEX volume; at least ${MIN_VALID_DAYS} are required.`,
      { daysWithVolume, closedDays: dates.length, missingDays, windowStart: dates[0], windowEnd: dates[dates.length - 1] },
    );
  }

  const exclusions: string[] = [
    `Pools beyond the top ${MAX_POOLS_FETCHED} by 24h USD volume at capture time were not fetched; a pool that was active earlier in the window but quiet at capture can therefore be absent.`,
    "The current open UTC day is excluded; centralized-exchange volume is excluded (DEX-only).",
    ...ranked
      .filter((c) => !material.includes(c))
      .map(
        (c) =>
          `Non-material candidate ${c.pool.address} (${c.pool.name}, ${c.pool.dex}): ${usd(c.volume30dUsd)} 30-day volume, ${((c.volume30dUsd / candidateTotalUsd) * 100).toFixed(4)}% of candidates.`,
      ),
  ];

  const notes: string[] = [
    "Live server-side fetch from CoinGecko onchain (DEX-only) data for this exact mint address; a familiar symbol proves nothing about an unverified mint.",
    `Candidates are the top pools by h24_volume_usd_desc at capture time (max ${MAX_POOLS_FETCHED}, mint as base or quote); material pools are the smallest descending-30-day-volume set reaching >=${MATERIAL_SHARE_PCT}% of candidate 30-day volume.`,
    "sharePct is a pool's share of candidate (considered) 30-day observed volume, so material shares sum to materialSharePct subject to 4-decimal rounding. Missing days contribute zero only to that observed-volume ranking and those shares; aggregate days missing a material pool stay null.",
    "OHLCV requested in USD, oriented with token=<mint>, with include_empty_intervals=true: a returned 0 is the source's documented no-swap interval (zero volume, no close) and an absent candle is missing (null), never imputed. The aggregate day is null if any material pool is missing that day.",
    closeOk
      ? `Close screen from the largest material pool ${primary.pool.address} (${primary.pool.name}, ${primary.pool.dex}); its latest candle was within 25% of the token price at capture. Zero-volume days have no close.`
      : "No reliable aggregate close: the largest material pool failed the orientation/price sanity check, so closeUsd is null.",
  ];
  const candidateH24 = candidates.map((c) => c.volume24hUsd);
  if (parsed.volume24hUsd !== null && parsed.volume24hUsd > 0 && candidateH24.every((v) => v !== null)) {
    const candidateH24Usd = candidateH24.reduce((sum: number, v) => sum + (v ?? 0), 0);
    notes.push(
      `Capture-time coverage check (not a 30-day reconciliation): candidate pools' h24 volume ${usd(candidateH24Usd)} vs the token record's h24 DEX volume ${usd(parsed.volume24hUsd)} (${((candidateH24Usd / parsed.volume24hUsd) * 100).toFixed(2)}%), read seconds apart.`,
    );
  } else {
    notes.push(
      "Capture-time h24 coverage check unavailable: the token record or a candidate pool did not report h24 volume.",
    );
  }

  const token: TokenSnapshot = {
    symbol: parsed.symbol,
    name: parsed.name,
    mint,
    priceUsd: parsed.priceUsd,
    priceAsOf: parsed.priceUsd === null ? null : capturedAt,
    pools,
    daily,
    coverage: {
      closedDays: dates.length,
      daysWithVolume,
      missingDays,
      materialPoolCount: pools.length,
      poolsConsidered: candidates.length,
      materialSharePct,
    },
    reconciliation: {
      tokenVolume30dUsd: null,
      poolVolume30dUsd: roundTo(cumulativeUsd, 2),
      differencePct: null,
      note: "No comparable CoinGecko 30-day DEX token total was used: the onchain token record exposes h24 volume only, token OHLCV covers only the most liquid pool, and coin-level market volume mixes centralized and decentralized venues. The capture-time h24 coverage check is in provenance notes.",
    },
    provenance: {
      endpoints: [
        "GET /onchain/networks/solana/tokens/{mint}",
        "GET /onchain/networks/solana/tokens/{mint}/pools?include=base_token,quote_token,dex&page=1&sort=h24_volume_usd_desc",
        "GET /onchain/networks/solana/pools/{pool}/ohlcv/day?aggregate=1&limit=35&currency=usd&token={mint}&include_empty_intervals=true",
      ],
      capturedAt,
      windowStart: dates[0],
      windowEnd: dates[dates.length - 1],
      notes,
      exclusions,
    },
  };

  return { token, capturedAt };
}

// ---------- in-memory cache (per server instance) ----------

const cache = new Map<string, { at: number; token: TokenSnapshot; capturedAt: string }>();
const inFlight = new Map<string, Promise<{ token: TokenSnapshot; capturedAt: string; cached: boolean }>>();

export async function getTokenSnapshot(
  mint: string,
  apiKey: string,
  opts: FetchOptions = {},
): Promise<{ token: TokenSnapshot; capturedAt: string; cached: boolean }> {
  const nowMs = (opts.now ?? new Date()).getTime();
  const hit = cache.get(mint);
  if (hit && nowMs - hit.at < CACHE_TTL_MS) {
    return { token: hit.token, capturedAt: hit.capturedAt, cached: true };
  }
  // Concurrent requests for one mint share a single upstream lookup.
  const pending = inFlight.get(mint);
  if (pending) return pending;
  const request = (async () => {
    const fresh = await fetchTokenSnapshot(mint, apiKey, opts);
    for (const [key, entry] of cache) {
      if (nowMs - entry.at >= CACHE_TTL_MS) cache.delete(key);
    }
    cache.delete(mint);
    cache.set(mint, { at: nowMs, ...fresh });
    while (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    return { ...fresh, cached: false };
  })();
  inFlight.set(mint, request);
  try {
    return await request;
  } finally {
    if (inFlight.get(mint) === request) inFlight.delete(mint);
  }
}

/** Test helper. */
export function clearTokenCache(): void {
  cache.clear();
  inFlight.clear();
}
