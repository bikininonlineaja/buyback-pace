/** Small, local display helpers for the UI. All of them render missing
 *  values as an em dash rather than inventing a number. */

const DASH = "—";

function ok(n: number | null | undefined): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

/** Headline money: $11.0M, $842K, $12,400. */
export function usdCompact(n: number | null | undefined): string {
  if (!ok(n)) return DASH;
  if (Math.abs(n) < 100_000) return usdFull(n);
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: "compact",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(n);
}

/** Exact money for tables, titles and exports. */
export function usdFull(n: number | null | undefined): string {
  if (!ok(n)) return DASH;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: Math.abs(n) >= 1000 ? 0 : 2,
    maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 2,
  }).format(n);
}

/** Token prices, which may be well under a dollar. */
export function usdPrice(n: number | null | undefined): string {
  if (!ok(n)) return DASH;
  if (Math.abs(n) < 1) {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      minimumSignificantDigits: 3,
      maximumSignificantDigits: 4,
    }).format(n);
  }
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(n);
}

export function pct(n: number | null | undefined, digits = 2): string {
  if (!ok(n)) return DASH;
  return `${n.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}%`;
}

export function int(n: number | null | undefined): string {
  if (!ok(n)) return DASH;
  return Math.round(n).toLocaleString("en-US");
}

/** Minimum days are always rounded up: a fraction of a day still needs the day. */
export function days(n: number | null | undefined): string {
  if (!ok(n)) return DASH;
  return Math.ceil(n).toLocaleString("en-US");
}

/** "12 Dec 2026, 07:14 UTC" — timestamps are never shown in a local zone. */
export function utcStamp(iso: string | null | undefined): string {
  if (!iso) return DASH;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const date = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(d);
  const time = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "UTC",
  }).format(d);
  return `${date}, ${time} UTC`;
}

/** "12 Dec 2026" from a YYYY-MM-DD UTC date. */
export function utcDate(ymd: string | null | undefined): string {
  if (!ymd) return DASH;
  const d = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return ymd;
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(d);
}

export function shortAddress(a: string): string {
  return a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-5)}` : a;
}

export const BASIS_LABEL = {
  mean: "Mean",
  median: "Median",
  stress: "Stress",
} as const;

export const VERDICT_LABEL = {
  consistent: "Consistent",
  inconsistent: "Inconsistent",
  "insufficient-data": "Insufficient data",
} as const;
