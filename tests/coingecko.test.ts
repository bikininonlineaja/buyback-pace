import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearTokenCache,
  closedUtcDates,
  CoinGeckoError,
  fetchTokenSnapshot,
  getTokenSnapshot,
  isValidSolanaMint,
  parsePoolOhlcv,
  parsePoolsResponse,
  parseTokenResponse,
} from "@/lib/coingecko-server";
import { GET } from "@/app/api/token/route";
import ohlcvFixture from "./fixtures/coingecko-ohlcv.json";
import poolsFixture from "./fixtures/coingecko-pools.json";
import tokenFixture from "./fixtures/coingecko-token.json";

const MINT = "So11111111111111111111111111111111111111112";
const NOW = new Date("2026-12-12T07:13:09.000Z");
const DATES = closedUtcDates(NOW);

describe("mint validation and window", () => {
  it("accepts Solana base58, rejects lookalikes", () => {
    expect(isValidSolanaMint(MINT)).toBe(true);
    expect(isValidSolanaMint("0OIl" + "1".repeat(36))).toBe(false);
    expect(isValidSolanaMint("short")).toBe(false);
    expect(isValidSolanaMint("1".repeat(45))).toBe(false);
    expect(isValidSolanaMint(null)).toBe(false);
    expect(isValidSolanaMint(` ${MINT} `)).toBe(false);
  });
  it("window is 30 closed UTC days ending yesterday", () => {
    expect(DATES).toHaveLength(30);
    expect(DATES[29]).toBe("2026-12-11");
    expect(DATES[0]).toBe("2026-11-12");
    expect(closedUtcDates(new Date("2026-01-01T00:00:01Z"))[29]).toBe("2025-12-31");
  });
});

describe("parsers (documented-shape fixtures)", () => {
  it("token: string price parsed, fallbacks safe", () => {
    expect(parseTokenResponse(tokenFixture, MINT)).toEqual({
      symbol: "SOL",
      name: "Wrapped SOL",
      priceUsd: 123.456,
      volume24hUsd: 1000000.5,
    });
    expect(() => parseTokenResponse({ data: {} }, MINT)).toThrow(CoinGeckoError);
    expect(
      parseTokenResponse({ data: { attributes: { price_usd: "n/a" } } }, MINT).priceUsd,
    ).toBeNull();
  });
  it("pools: dedupes, drops invalid addresses, resolves DEX names", () => {
    const pools = parsePoolsResponse(poolsFixture);
    expect(pools).toHaveLength(2);
    expect(pools[0]).toMatchObject({ dex: "Orca", volume24hUsd: 500000.25 });
    expect(pools[1].dex).toBe("Raydium");
  });
  it("ohlcv: open day and out-of-window dropped, gaps stay null", () => {
    const daily = parsePoolOhlcv(ohlcvFixture, DATES, { requestedToken: MINT });
    expect(daily).toHaveLength(30);
    expect(daily.find((d) => d.date === "2026-12-11")).toEqual({
      date: "2026-12-11",
      volumeUsd: 300000.5,
      closeUsd: 124,
    });
    expect(daily.find((d) => d.date === "2026-12-09")?.volumeUsd).toBeNull();
    expect(daily.some((d) => d.volumeUsd === 999999)).toBe(false);
  });
  it("ohlcv: close dropped without mint attribution or on meta mismatch", () => {
    const noToken = parsePoolOhlcv(ohlcvFixture, DATES);
    expect(noToken.every((d) => d.closeUsd === null)).toBe(true);
    expect(noToken.find((d) => d.date === "2026-12-11")?.volumeUsd).toBe(300000.5);
    const mismatch = parsePoolOhlcv(ohlcvFixture, DATES, {
      requestedToken: "C".repeat(40),
    });
    expect(mismatch.every((d) => d.closeUsd === null)).toBe(true);
  });
  it("ohlcv: duplicate dates and bad volumes become null, not a guess", () => {
    const json = {
      data: {
        attributes: {
          ohlcv_list: [
            [1796947200, 1, 1, 1, 1, 100],
            [1796947200, 1, 1, 1, 1, 200],
            [1796860800, 1, 1, 1, 1, -5],
            ["junk"],
          ],
        },
      },
    };
    const daily = parsePoolOhlcv(json, DATES, { requestedToken: MINT });
    expect(daily.find((d) => d.date === "2026-12-11")?.volumeUsd).toBeNull();
    expect(daily.find((d) => d.date === "2026-12-10")?.volumeUsd).toBeNull();
  });
});

// ---------- fetch flow with a mock transport (no live key exists) ----------

function ohlcvJson(days: string[], volume: number, close = 120) {
  return {
    data: {
      attributes: {
        ohlcv_list: days.map((d) => [
          Date.parse(`${d}T00:00:00Z`) / 1000,
          close, close, close, close, volume,
        ]),
      },
    },
    meta: { base: { address: MINT }, quote: { address: "E".repeat(40) } },
  };
}

function mockFetch(handler: (url: string) => Response) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return handler(String(url));
  });
  return { fetchFn: fn as unknown as typeof fetch, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

function happyHandler(url: string): Response {
  if (url.includes("/ohlcv/day")) {
    return json(ohlcvJson(DATES, url.includes("A".repeat(40)) ? 600_000 : 400_000));
  }
  if (url.includes("/pools?")) return json(poolsFixture);
  return json(tokenFixture);
}

// ---------- canonical-methodology scenarios ----------

const poolAddr = (c: string) => c.repeat(40);

function tokenJson(price = 100, h24: number | null = 10_000) {
  return {
    data: {
      attributes: {
        address: MINT,
        name: "Test Token",
        symbol: "TST",
        price_usd: String(price),
        ...(h24 === null ? {} : { volume_usd: { h24: String(h24) } }),
      },
    },
  };
}

function poolsJson(
  specs: { address: string; h24?: number; base?: string; quote?: string; name?: string }[],
) {
  return {
    data: specs.map((spec, i) => ({
      id: `solana_${spec.address}`,
      type: "pool",
      attributes: {
        address: spec.address,
        name: spec.name ?? `TST / P${i}`,
        volume_usd: { h24: String(spec.h24 ?? 1000 - i) },
        reserve_in_usd: "1",
      },
      relationships: {
        base_token: { data: { id: `solana_${spec.base ?? MINT}`, type: "token" } },
        quote_token: {
          data: { id: `solana_${spec.quote ?? poolAddr("E")}`, type: "token" },
        },
        dex: { data: { id: "orca", type: "dex" } },
      },
    })),
    included: [{ id: "orca", type: "dex", attributes: { name: "Orca" } }],
  };
}

/** rows: [UTC date, volume, close]; metaMint null omits meta entirely. */
function ohlcvRows(rows: [string, number, number][], metaMint: string | null = MINT) {
  return {
    data: {
      attributes: {
        ohlcv_list: rows.map(([date, volume, close]) => [
          Date.parse(`${date}T00:00:00Z`) / 1000,
          close, close, close, close, volume,
        ]),
      },
    },
    ...(metaMint
      ? { meta: { base: { address: metaMint }, quote: { address: poolAddr("E") } } }
      : {}),
  };
}

const flatRows = (volume: number, close = 100): [string, number, number][] =>
  DATES.map((d) => [d, volume, close]);

function scenarioFetch(
  pools: unknown,
  ohlcv: Record<string, unknown>,
  token: unknown = tokenJson(),
) {
  return mockFetch((url) => {
    if (url.includes("/ohlcv/day")) {
      const address = Object.keys(ohlcv).find((a) => url.includes(`/pools/${a}/`));
      return address ? json(ohlcv[address]) : json({}, 404);
    }
    if (url.includes("/pools?")) return json(pools);
    return json(token);
  });
}


describe("fetchTokenSnapshot", () => {
  beforeEach(() => clearTokenCache());

  it("builds a TokenSnapshot; key only in header, closes requested for the mint", async () => {
    const { fetchFn, calls } = mockFetch(happyHandler);
    const { token, capturedAt } = await fetchTokenSnapshot(MINT, "test-key", {
      fetchFn,
      now: NOW,
    });
    expect(capturedAt).toBe(NOW.toISOString());
    expect(token.symbol).toBe("SOL");
    expect(token.pools).toHaveLength(2);
    expect(token.daily[0].volumeUsd).toBe(1_000_000);
    expect(token.coverage).toMatchObject({
      daysWithVolume: 30,
      materialPoolCount: 2,
      poolsConsidered: 2,
      materialSharePct: 100,
    });
    expect(token.reconciliation).toMatchObject({
      tokenVolume30dUsd: null,
      poolVolume30dUsd: 30_000_000,
      differencePct: null,
    });
    expect(token.reconciliation?.note).toMatch(/No comparable CoinGecko 30-day DEX token total/);
    expect(token.provenance.notes.join(" ")).toMatch(
      /Capture-time coverage check \(not a 30-day reconciliation\).*60\.00%/,
    );
    expect(token.pools[0].sharePct).toBeCloseTo(60);
    for (const c of calls) {
      expect(c.url).not.toContain("test-key");
      expect(c.url).toMatch(/^https:\/\/pro-api\.coingecko\.com\/api\/v3\//);
      expect((c.init?.headers as Record<string, string>)["x-cg-pro-api-key"]).toBe("test-key");
      expect(c.init?.redirect).toBe("manual");
    }
    const ohlcvCalls = calls.filter((c) => c.url.includes("/ohlcv/day"));
    expect(ohlcvCalls).toHaveLength(2);
    expect(ohlcvCalls[0].url).toContain(`token=${MINT}`);
    expect(ohlcvCalls[0].url).toContain("include_empty_intervals=true");
    expect(calls.find((c) => c.url.includes("/pools?"))?.url).toContain(
      "include=base_token,quote_token,dex&page=1&sort=h24_volume_usd_desc",
    );
  });

  it("429 passes through with no retry", async () => {
    const { fetchFn, calls } = mockFetch(() => json({ status: "nope" }, 429));
    await expect(
      fetchTokenSnapshot(MINT, "k", { fetchFn, now: NOW }),
    ).rejects.toMatchObject({ status: 429, code: "rate_limited" });
    expect(calls).toHaveLength(1);
  });

  it("fewer than 20 valid days is 422 with details", async () => {
    const { fetchFn } = mockFetch((url) =>
      url.includes("/ohlcv/day")
        ? json(ohlcvJson(DATES.slice(0, 10), 1000))
        : happyHandler(url),
    );
    const err = await fetchTokenSnapshot(MINT, "k", { fetchFn, now: NOW }).catch((e) => e);
    expect(err).toBeInstanceOf(CoinGeckoError);
    expect(err.status).toBe(422);
    expect(err.details.daysWithVolume).toBe(10);
    expect(err.details.missingDays).toHaveLength(20);
  });

  it("one pool failing aborts instead of understating volume", async () => {
    const { fetchFn } = mockFetch((url) =>
      url.includes("B".repeat(40)) ? json({}, 500) : happyHandler(url),
    );
    await expect(
      fetchTokenSnapshot(MINT, "k", { fetchFn, now: NOW }),
    ).rejects.toMatchObject({ status: 502 });
  });

  it("caches per mint for 10 minutes", async () => {
    const { fetchFn, calls } = mockFetch(happyHandler);
    const first = await getTokenSnapshot(MINT, "k", { fetchFn, now: NOW });
    const n = calls.length;
    const second = await getTokenSnapshot(MINT, "k", {
      fetchFn,
      now: new Date(NOW.getTime() + 9 * 60_000),
    });
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(calls).toHaveLength(n);
    const third = await getTokenSnapshot(MINT, "k", {
      fetchFn,
      now: new Date(NOW.getTime() + 11 * 60_000),
    });
    expect(third.cached).toBe(false);
    expect(calls.length).toBeGreaterThan(n);
  });
});

describe("canonical methodology (same rules as the bundled snapshot)", () => {
  beforeEach(() => clearTokenCache());

  it("candidates: mint must be base or quote", () => {
    const pools = parsePoolsResponse(
      poolsJson([
        { address: poolAddr("A") },
        { address: poolAddr("B"), base: poolAddr("C"), quote: MINT },
        { address: poolAddr("D"), base: poolAddr("C"), quote: poolAddr("E") },
      ]),
      MINT,
    );
    expect(pools.map((x) => x.address)).toEqual([poolAddr("A"), poolAddr("B")]);
  });

  it("zero vs missing: returned 0 has no close, absent and non-midnight stay null", () => {
    const body = ohlcvRows([
      [DATES[0], 0, 99], // empty interval, carried-forward close
      [DATES[2], 500, 101],
    ]);
    body.data.attributes.ohlcv_list.push([
      Date.parse(`${DATES[3]}T01:00:00Z`) / 1000, 1, 1, 1, 1, 777,
    ]);
    const daily = parsePoolOhlcv(body, DATES, { requestedToken: MINT });
    expect(daily[0]).toEqual({ date: DATES[0], volumeUsd: 0, closeUsd: null });
    expect(daily[1]).toEqual({ date: DATES[1], volumeUsd: null, closeUsd: null });
    expect(daily[2]).toEqual({ date: DATES[2], volumeUsd: 500, closeUsd: 101 });
    expect(daily[3].volumeUsd).toBeNull();
    // No meta at all: volume is kept, no close is attributed.
    const noMeta = parsePoolOhlcv(ohlcvRows(flatRows(500), null), DATES, {
      requestedToken: MINT,
    });
    expect(noMeta[0].volumeUsd).toBe(500);
    expect(noMeta.every((d) => d.closeUsd === null)).toBe(true);
  });

  it("max 10 candidates, material = smallest set reaching 95%, exclusions named", async () => {
    const letters = "ABCDEFGHJKLM"; // 11 listed pools, all valid base58
    const perDay = [500, 300, 100, 60, 20, 10, 5, 3, 1, 1, 999_999];
    const specs = [...letters].map((c, i) => ({
      address: poolAddr(c),
      h24: 1100 - i * 100,
    }));
    const ohlcv = Object.fromEntries(
      specs.map((spec, i) => [spec.address, ohlcvRows(flatRows(perDay[i]))]),
    );
    const { fetchFn, calls } = scenarioFetch(poolsJson(specs), ohlcv);
    const { token } = await fetchTokenSnapshot(MINT, "k", { fetchFn, now: NOW });

    // 11th listed pool was never fetched, however large it would have been.
    expect(calls.filter((c) => c.url.includes("/ohlcv/day"))).toHaveLength(10);
    expect(calls.some((c) => c.url.includes(poolAddr("M")))).toBe(false);
    // Candidates total $1,000/day; 50+30+10 = 90%, +6 = 96% is the first >=95%.
    expect(token.coverage).toMatchObject({
      poolsConsidered: 10,
      materialPoolCount: 4,
      materialSharePct: 96,
      daysWithVolume: 30,
    });
    expect(token.pools.map((x) => x.address)).toEqual(
      ["A", "B", "C", "D"].map(poolAddr),
    );
    expect(token.pools.map((x) => x.sharePct)).toEqual([50, 30, 10, 6]);
    expect(token.daily[0].volumeUsd).toBe(960);
    expect(token.reconciliation).toMatchObject({
      tokenVolume30dUsd: null,
      poolVolume30dUsd: 28_800,
      differencePct: null,
    });
    const nonMaterial = token.provenance.exclusions.filter((e) =>
      e.startsWith("Non-material candidate"),
    );
    expect(nonMaterial).toHaveLength(6);
    expect(nonMaterial[0]).toContain(poolAddr("E"));
    expect(nonMaterial[0]).toContain("$600.00 30-day volume, 2.0000% of candidates");
    expect(token.provenance.exclusions.join(" ")).not.toContain(poolAddr("M"));
    expect(token.provenance.notes.join(" ")).toMatch(
      /Capture-time coverage check \(not a 30-day reconciliation\).*65\.00%/,
    );
  });

  it("aggregate is null when any material pool is missing; a zero day still sums", async () => {
    const a = poolAddr("A");
    const b = poolAddr("B");
    const bRows = flatRows(400_000, 50).slice(1); // DATES[0] absent
    bRows[0] = [DATES[1], 0, 50]; // DATES[1] returned zero
    const { fetchFn } = scenarioFetch(poolsJson([{ address: a }, { address: b }]), {
      [a]: ohlcvRows(flatRows(600_000, 100)),
      [b]: ohlcvRows(bRows),
    });
    const { token } = await fetchTokenSnapshot(MINT, "k", { fetchFn, now: NOW });
    expect(token.pools).toHaveLength(2);
    expect(token.daily[0]).toEqual({ date: DATES[0], volumeUsd: null, closeUsd: null });
    expect(token.daily[1].volumeUsd).toBe(600_000);
    expect(token.coverage).toMatchObject({ daysWithVolume: 29, missingDays: [DATES[0]] });
    // Largest material pool's close (100), not volume-weighted (80).
    expect(token.daily[2].closeUsd).toBe(100);
    expect(token.provenance.notes.join(" ")).toContain(`largest material pool ${a}`);
  });

  it("material-pool gaps can fail closed at 422 even when another pool is complete", async () => {
    const a = poolAddr("A");
    const b = poolAddr("B");
    const { fetchFn } = scenarioFetch(poolsJson([{ address: a }, { address: b }]), {
      [a]: ohlcvRows(flatRows(600_000)),
      [b]: ohlcvRows(flatRows(400_000).slice(11)),
    });
    const err = await fetchTokenSnapshot(MINT, "k", { fetchFn, now: NOW }).catch((e) => e);
    expect(err).toBeInstanceOf(CoinGeckoError);
    expect(err.status).toBe(422);
    expect(err.details.daysWithVolume).toBe(19);
  });

  it("close gate: latest candle within 25% passes, beyond it or bad meta nulls closes", async () => {
    const a = poolAddr("A");
    const onePool = (body: unknown, token: unknown = tokenJson(100)) =>
      scenarioFetch(poolsJson([{ address: a }]), { [a]: body }, token).fetchFn;

    // Most recent candle is the still-open current day; exactly +25% passes,
    // and that candle is a sanity gate only, never window data.
    const atGate = await fetchTokenSnapshot(MINT, "k", {
      fetchFn: onePool(ohlcvRows([...flatRows(1000, 100), ["2026-12-12", 5, 125]])),
      now: NOW,
    });
    expect(atGate.token.daily).toHaveLength(30);
    expect(atGate.token.daily.every((d) => d.closeUsd === 100)).toBe(true);

    const beyond = await fetchTokenSnapshot(MINT, "k", {
      fetchFn: onePool(ohlcvRows([...flatRows(1000, 100), ["2026-12-12", 5, 126]])),
      now: NOW,
    });
    expect(beyond.token.daily.every((d) => d.closeUsd === null)).toBe(true);
    expect(beyond.token.daily[0].volumeUsd).toBe(1000);
    expect(beyond.token.provenance.notes.join(" ")).toMatch(/No reliable aggregate close/);

    const badMeta = await fetchTokenSnapshot(MINT, "k", {
      fetchFn: onePool(ohlcvRows(flatRows(1000, 100), poolAddr("C"))),
      now: NOW,
    });
    expect(badMeta.token.daily.every((d) => d.closeUsd === null)).toBe(true);
    expect(badMeta.token.pools[0].daily.every((d) => d.closeUsd === null)).toBe(true);
  });

  it("h24 coverage check is reported unavailable, not invented, without h24 fields", async () => {
    const a = poolAddr("A");
    const { fetchFn } = scenarioFetch(
      poolsJson([{ address: a }]),
      { [a]: ohlcvRows(flatRows(1000)) },
      tokenJson(100, null),
    );
    const { token } = await fetchTokenSnapshot(MINT, "k", { fetchFn, now: NOW });
    expect(token.provenance.notes.join(" ")).toMatch(/h24 coverage check unavailable/);
    expect(token.reconciliation?.differencePct).toBeNull();
  });
});

describe("route", () => {
  it("400 on invalid mint, 503 clean JSON when unconfigured", async () => {
    delete process.env.COINGECKO_API_KEY;
    const bad = await GET(new Request("http://x/api/token?mint=not!!base58"));
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe("invalid_mint");

    const missing = await GET(new Request("http://x/api/token"));
    expect(missing.status).toBe(400);

    const unconfigured = await GET(new Request(`http://x/api/token?mint=${MINT}`));
    expect(unconfigured.status).toBe(503);
    const body = await unconfigured.json();
    expect(body.error).toBe("not_configured");
    expect(body.message).toMatch(/snapshot still works/);
  });
});

describe("lookup resilience", () => {
  beforeEach(() => clearTokenCache());
  it("concurrent requests for one mint share one upstream lookup", async () => {
    let calls = 0;
    const slow = (async (url: string | URL) => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return happyHandler(String(url));
    }) as unknown as typeof fetch;
    const [a, b] = await Promise.all([
      getTokenSnapshot(MINT, "k", { fetchFn: slow, now: NOW }),
      getTokenSnapshot(MINT, "k", { fetchFn: slow, now: NOW }),
    ]);
    expect(a.token.symbol).toBe(b.token.symbol);
    expect(calls).toBe(4); // token + pools + 2 pool OHLCV, once
  });
  it("timeout stays armed through JSON parsing", async () => {
    const stalled = (async (_url: string | URL, init?: RequestInit) => ({
      status: 200,
      ok: true,
      json: () =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
        }),
    })) as unknown as typeof fetch;
    await expect(
      fetchTokenSnapshot(MINT, "k", { fetchFn: stalled, now: NOW, deadlineMs: 30 }),
    ).rejects.toMatchObject({ status: 504, code: "upstream_timeout" });
  });
});
