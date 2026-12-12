/**
 * Deterministic display formatting (en-US, UTC). This is the only place
 * rounding happens; lib/calc.ts keeps full precision.
 * Null / undefined / non-finite values render as an em dash, never as $0.
 */

export const MISSING = "—";

function usable(v: number | null | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

const grouped = (v: number, digits: number) =>
  new Intl.NumberFormat("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(v);

/** Small magnitudes (token prices) keep significant digits instead of $0.00. */
function smallUsd(abs: number): string {
  if (abs === 0) return "0.00";
  if (abs >= 0.01) return grouped(abs, 4).replace(/0+$/, "").replace(/\.$/, ".00");
  // e.g. 0.00001234 -> "0.00001234" (4 significant digits, no exponent
  // until the value is so small that fixed notation would be unreadable).
  if (abs >= 1e-8) {
    const decimals = Math.min(12, Math.ceil(-Math.log10(abs)) + 3);
    return abs.toFixed(decimals).replace(/0+$/, "");
  }
  return abs.toExponential(2);
}

/**
 * Compact for millions and up ($11.08M, $1.23B), full grouped dollars below
 * that ($999,999), significant digits for sub-dollar prices.
 */
export function formatUsd(value: number | null | undefined): string {
  if (!usable(value)) return MISSING;
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs >= 1e12) return `${sign}$${grouped(abs / 1e12, 2)}T`;
  if (abs >= 1e9) return `${sign}$${grouped(abs / 1e9, 2)}B`;
  if (abs >= 1e6) return `${sign}$${grouped(abs / 1e6, 2)}M`;
  if (abs >= 1000) return `${sign}$${grouped(abs, 0)}`;
  if (abs >= 1) return `${sign}$${grouped(abs, 2)}`;
  return `${sign}$${smallUsd(abs)}`;
}

/** Full grouped dollars with cents, for exports and audit tables. */
export function formatUsdFull(value: number | null | undefined): string {
  if (!usable(value)) return MISSING;
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs > 0 && abs < 0.01) return `${sign}$${smallUsd(abs)}`;
  return `${sign}$${grouped(abs, 2)}`;
}

/** Percent with a fixed number of decimals (default 2). Input is already in percent units. */
export function formatPct(
  value: number | null | undefined,
  digits = 2,
): string {
  if (!usable(value)) return MISSING;
  return `${grouped(value, digits)}%`;
}

/**
 * Human duration: "1 day", "30 days", "90 days (~3.0 months)",
 * "730 days (~2.0 years)". The exact day count always stays visible.
 */
export function formatDays(value: number | null | undefined): string {
  if (!usable(value)) return MISSING;
  const days = Math.round(value);
  const label = `${grouped(days, 0)} ${days === 1 ? "day" : "days"}`;
  if (days >= 365) return `${label} (~${(days / 365).toFixed(1)} years)`;
  if (days >= 60) return `${label} (~${(days / 30.44).toFixed(1)} months)`;
  return label;
}

/** Alias kept for UI wording ("duration" vs "days"). */
export const formatDuration = formatDays;

/**
 * "2026-12-01" -> "Dec 1, 2026". ISO datetimes are rendered in UTC.
 * Unparseable input is returned unchanged rather than inventing a date.
 */
export function formatDate(value: string | null | undefined): string {
  if (!value) return MISSING;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const date = dateOnly
    ? new Date(Date.UTC(+dateOnly[1], +dateOnly[2] - 1, +dateOnly[3]))
    : new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

/** ISO datetime -> "Dec 12, 2026, 07:13 UTC". */
export function formatDateTimeUtc(value: string | null | undefined): string {
  if (!value) return MISSING;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const time = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
  return `${formatDate(value)}, ${time} UTC`;
}
