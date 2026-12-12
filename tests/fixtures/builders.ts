import type { DailyPoint, PoolSeries, TokenSnapshot } from "@/lib/types";

/** 30 closed UTC dates ending 2026-12-11. */
export const DATES: string[] = Array.from({ length: 30 }, (_, i) =>
  new Date(Date.UTC(2026, 11, 11) - (29 - i) * 86_400_000)
    .toISOString()
    .slice(0, 10),
);

export function dailyFrom(
  volumes: (number | null)[],
  closes?: (number | null)[],
): DailyPoint[] {
  return DATES.map((date, i) => ({
    date,
    volumeUsd: volumes[i] ?? null,
    closeUsd: closes ? (closes[i] ?? null) : null,
  }));
}

export function poolFrom(
  address: string,
  volumes: (number | null)[],
  closes?: (number | null)[],
): PoolSeries {
  const daily = dailyFrom(volumes, closes);
  return {
    address,
    dex: "test-dex",
    name: `TST / USDC ${address.slice(0, 4)}`,
    daily,
    volume30dUsd: daily.reduce((s, d) => s + (d.volumeUsd ?? 0), 0),
    sharePct: 0,
    missingDays: daily.filter((d) => d.volumeUsd === null).map((d) => d.date),
  };
}

export const flat = (v: number, n = 30): number[] => Array(n).fill(v);

export function makeToken(
  volumes: (number | null)[] = flat(1_000_000),
  opts: {
    priceUsd?: number | null;
    closes?: (number | null)[];
    pools?: PoolSeries[];
  } = {},
): TokenSnapshot {
  const daily = dailyFrom(volumes, opts.closes);
  const pools = opts.pools ?? [poolFrom("PoolAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", volumes, opts.closes)];
  const missing = daily.filter((d) => d.volumeUsd === null).map((d) => d.date);
  return {
    symbol: "TST",
    name: "Test Token",
    mint: "TSTmint1111111111111111111111111111111111",
    priceUsd: opts.priceUsd === undefined ? 2 : opts.priceUsd,
    priceAsOf: "2026-12-12T00:00:00.000Z",
    pools,
    daily,
    coverage: {
      closedDays: 30,
      daysWithVolume: 30 - missing.length,
      missingDays: missing,
      materialPoolCount: pools.length,
      poolsConsidered: pools.length,
      materialSharePct: 100,
    },
    reconciliation: null,
    provenance: {
      endpoints: ["GET /onchain/networks/solana/tokens/{mint}/pools"],
      capturedAt: "2026-12-12T00:00:00.000Z",
      windowStart: DATES[0],
      windowEnd: DATES[29],
      notes: ["fixture"],
      exclusions: [],
    },
  };
}
