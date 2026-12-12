export interface DailyPoint {
  /** UTC calendar date, YYYY-MM-DD. Only closed days are included. */
  date: string;
  /** DEX volume in USD for that closed UTC day, or null when the source returned no usable value. */
  volumeUsd: number | null;
  /** Close-based USD price screen when reliably available; otherwise null/omitted. */
  closeUsd?: number | null;
}

export interface PoolSeries {
  address: string;
  dex: string;
  name: string;
  daily: DailyPoint[];
  volume30dUsd: number;
  sharePct: number;
  missingDays: string[];
}

export interface TokenProvenance {
  endpoints: string[];
  capturedAt: string;
  windowStart: string;
  windowEnd: string;
  notes: string[];
  exclusions: string[];
}

export interface TokenSnapshot {
  symbol: string;
  name: string;
  mint: string;
  priceUsd: number | null;
  priceAsOf: string | null;
  pools: PoolSeries[];
  /** Aggregate of material pools, one entry per closed UTC day in the window. */
  daily: DailyPoint[];
  coverage: {
    closedDays: number;
    daysWithVolume: number;
    missingDays: string[];
    materialPoolCount: number;
    poolsConsidered: number;
    materialSharePct: number | null;
  };
  reconciliation: {
    tokenVolume30dUsd: number | null;
    poolVolume30dUsd: number;
    differencePct: number | null;
    note: string;
  } | null;
  provenance: TokenProvenance;
}

export interface SnapshotFile {
  schemaVersion: 1;
  capturedAt: string;
  window: { startDate: string; endDate: string; closedDays: number; timezone: "UTC" };
  source: string;
  tokens: TokenSnapshot[];
}

export type VolumeBasis = "mean" | "median" | "stress";

export interface ProposalInput {
  budgetUsd: number;
  durationDays: number;
  participationCapPct: number;
  basis: VolumeBasis;
  maxPriceUsd?: number | null;
}
