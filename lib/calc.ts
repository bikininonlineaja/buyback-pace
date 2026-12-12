/**
 * Buyback Pace — pure calculation engine.
 *
 * What this does: checks whether a proposed token-buyback budget, deadline,
 * and self-imposed participation cap are arithmetically consistent with the
 * token's recent historical DEX volume (30 closed UTC days).
 *
 * What this deliberately does NOT do:
 * - No slippage, price-impact, or executable-price estimate. Historical
 *   traded volume is not order-book / AMM depth.
 * - No prediction that future volume will resemble the window, and no
 *   guarantee that a "consistent" proposal can actually be completed.
 * - DEX material pools only. Centralised-exchange volume is not in the input data.
 *
 * Methodology decisions (documented here so UI, exports, and docs can quote
 * one source of truth):
 *
 * 1. Stress basis = 50% of the MEDIAN daily volume (not 50% of the mean).
 *    The median already discards spike days; halving it asks "would the
 *    proposal still fit if a typical day printed only half its usual
 *    volume?". Halving the mean would let a few spike days inflate even the
 *    stress case. This matches the pre-build audit figures (e.g. a token
 *    with ~$11.08M mean capacity and ~$4.12M stress capacity: ~37% of the
 *    mean, i.e. half of an ~$8.25M median).
 *
 * 2. Maximum price. A max price can never turn volume arithmetic into an
 *    execution guarantee, so it never upgrades a verdict. But if the
 *    captured price was already above the proposal's own cap, the terms
 *    did not permit starting at that captured price, so the verdict is
 *    "inconsistent"
 *    with an explicit reason — only when a snapshot price actually exists.
 *    The closed-day close screen is purely informative (how many recent
 *    closes were at or below the cap); it never changes the verdict.
 *
 * 3. Fail closed. Fewer than 20 valid volume days out of the 30-day window,
 *    a non-positive basis volume, or invalid inputs produce
 *    "insufficient-data" with null derived capacities, never a guess.
 *
 * 4. No intermediate rounding. All arithmetic is full-precision; rounding
 *    happens only at display time (see lib/format.ts). The single tolerance
 *    is a relative epsilon of 1e-9, plus a half-cent allowance on
 *    budget-vs-capacity comparisons, so a budget typed as exactly the
 *    maximum displayed to cents is not rejected by display rounding.
 *
 * 5. Bases are scenarios, not expected totals. Mean x duration is the
 *    aggregate only if the observed distribution repeated; median (and
 *    stress) x duration asks what a run of typical (or half-typical) days
 *    would allow. Comparing them exposes dependence on above-median and
 *    spike days; none is a forecast.
 */

import type {
  DailyPoint,
  PoolSeries,
  ProposalInput,
  TokenSnapshot,
  VolumeBasis,
} from "./types";

/** Minimum valid volume days required before any verdict is offered. */
export const MIN_VALID_DAYS = 20;

/** Relative tolerance for budget/capacity and price/cap comparisons. */
export const RELATIVE_EPSILON = 1e-9;

/** Half a cent: the most a maximum displayed to cents can overstate itself. */
export const DISPLAY_CENT_TOLERANCE_USD = 0.005;

/** Generous UI bounds; anything beyond them is a typo, not a proposal. */
export const MAX_BUDGET_USD = 1_000_000_000_000;
export const MAX_PRICE_USD = 1_000_000_000;

/**
 * Strict decimal input. Accepts plain digits, a decimal point, properly
 * grouped thousands commas, and one leading "$" or trailing "%". Rejects
 * (as NaN) "2,5" (never silently 25), Infinity, exponents, hex, embedded
 * spaces, and anything else Number() would quietly reinterpret.
 */
export function parseProposalNumber(raw: string): number {
  let s = raw.trim();
  if (s.startsWith("$")) s = s.slice(1).trim();
  else if (s.endsWith("%")) s = s.slice(0, -1).trim();
  const plain = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;
  const grouped = /^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
  if (!plain.test(s) && !grouped.test(s)) return Number.NaN;
  const n = Number(s.replaceAll(",", ""));
  return Number.isFinite(n) ? n : Number.NaN;
}

/** True once a closed-day window no longer ends yesterday in UTC. */
export function windowIsStale(windowEnd: string, now: Date): boolean {
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const yesterday = new Date(todayUtc - 86_400_000).toISOString().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(windowEnd) && windowEnd < yesterday;
}

function budgetToleranceUsd(referenceUsd: number): number {
  return DISPLAY_CENT_TOLERANCE_USD + Math.abs(referenceUsd) * RELATIVE_EPSILON;
}

/** Shared budget-vs-capacity comparison (engine, sensitivity cards, UI). */
export function budgetFitsCapacity(budgetUsd: number, capacityUsd: number): boolean {
  return (
    Number.isFinite(budgetUsd) &&
    Number.isFinite(capacityUsd) &&
    budgetUsd <= capacityUsd + budgetToleranceUsd(capacityUsd)
  );
}

function minimumDaysFor(budgetUsd: number, dailyCapacityUsd: number): number {
  // Same tolerance as the fit check, so the displayed maximum needs the
  // stated duration, not one extra day created by cent rounding.
  const effective = Math.max(0, budgetUsd - budgetToleranceUsd(budgetUsd));
  return Math.max(1, Math.ceil(effective / dailyCapacityUsd));
}

export type Verdict = "consistent" | "inconsistent" | "insufficient-data";

export interface SensitivityRow {
  basis: VolumeBasis;
  dailyVolumeUsd: number | null;
  dailyCapacityUsd: number | null;
  maxBudgetUsd: number | null;
  minimumDaysNeeded: number | null;
}

export interface PriceScreen {
  maxPriceUsd: number;
  snapshotPriceUsd: number | null;
  /** Null when there is no snapshot price to compare. */
  snapshotWithinCap: boolean | null;
  closedDaysWithClose: number;
  closedDaysWithinCap: number;
  /** Share of closes at or below the cap, in percent; null if no closes. */
  shareWithinCapPct: number | null;
}

export interface Assessment {
  verdict: Verdict;
  reasons: string[];
  basisDailyVolumeUsd: number | null;
  meanDailyVolumeUsd: number | null;
  medianDailyVolumeUsd: number | null;
  /** 50% of the median daily volume. See methodology note 1 above. */
  stressDailyVolumeUsd: number | null;
  dailyCapacityUsd: number | null;
  maxConsistentBudgetUsd: number | null;
  minimumDaysNeeded: number | null;
  requiredParticipationPct: number | null;
  daysUsed: number;
  missingDays: string[];
  /** Days where some (but not all) included pools had no usable volume. */
  partialDays: string[];
  sensitivity: SensitivityRow[];
  priceScreen: PriceScreen | null;
  dailyUsed: DailyPoint[];
}

/** Arithmetic mean. Returns NaN for an empty array. */
function dayWord(n: number): string {
  return n === 1 ? "day" : "days";
}

export function mean(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

/**
 * Median. For an even count, the mean of the two middle values.
 * Returns NaN for an empty array. Does not mutate the input.
 */
export function median(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function isValidVolume(v: number | null | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

function isValidPrice(v: number | null | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

/** Volumes that may enter a basis: non-null, finite, >= 0. */
export function validVolumes(daily: DailyPoint[]): number[] {
  const out: number[] = [];
  for (const d of daily) if (isValidVolume(d.volumeUsd)) out.push(d.volumeUsd);
  return out;
}

/**
 * Daily volume for a basis, or null when no valid day exists.
 * stress = 0.5 * median (see methodology note 1 in the file header).
 */
export function dailyVolumeBasis(
  daily: DailyPoint[],
  basis: VolumeBasis,
): number | null {
  const values = validVolumes(daily);
  if (values.length === 0) return null;
  if (basis === "mean") return mean(values);
  if (basis === "median") return median(values);
  return 0.5 * median(values);
}

/**
 * Sum per-pool series into one daily series over `dates`.
 *
 * - A day is null when every pool is missing/invalid that day (never
 *   backfilled with zero: "no data" and "no trades" are different claims).
 * - A day where some pools report and others do not is summed from the
 *   reporting pools and listed in `partialDays`, so the understatement is
 *   visible rather than hidden.
 * - `closeUsd` is the close of the largest included pool (by 30-day volume),
 *   the same close-screen source rule as the token aggregate; null when that
 *   pool has no valid close or no positive volume that day.
 */
export function aggregatePools(
  pools: PoolSeries[],
  dates: string[],
): { daily: DailyPoint[]; partialDays: string[] } {
  const byPool = pools.map((p) => new Map(p.daily.map((d) => [d.date, d])));
  const largest = pools.reduce<number>(
    (best, p, i) => (best < 0 || p.volume30dUsd > pools[best].volume30dUsd ? i : best),
    -1,
  );
  const partialDays: string[] = [];

  const daily = dates.map((date): DailyPoint => {
    let volume = 0;
    let reporting = 0;

    for (const series of byPool) {
      const point = series.get(date);
      if (!point || !isValidVolume(point.volumeUsd)) continue;
      reporting += 1;
      volume += point.volumeUsd;
    }

    if (reporting === 0) return { date, volumeUsd: null, closeUsd: null };
    if (reporting < pools.length) partialDays.push(date);
    const lead = largest >= 0 ? byPool[largest].get(date) : undefined;
    return {
      date,
      volumeUsd: volume,
      closeUsd:
        lead && isValidVolume(lead.volumeUsd) && lead.volumeUsd > 0 && isValidPrice(lead.closeUsd)
          ? lead.closeUsd
          : null,
    };
  });

  return { daily, partialDays };
}

function validateInput(input: ProposalInput): string[] {
  const problems: string[] = [];
  if (!Number.isFinite(input.budgetUsd) || input.budgetUsd <= 0 || input.budgetUsd > MAX_BUDGET_USD) {
    problems.push("Budget must be a finite number greater than zero and at most $1 trillion.");
  }
  if (!Number.isFinite(input.durationDays) || input.durationDays < 1) {
    problems.push("Duration must be a finite number of at least 1 day.");
  }
  if (
    !Number.isFinite(input.participationCapPct) ||
    input.participationCapPct <= 0 ||
    input.participationCapPct > 100
  ) {
    problems.push(
      "Participation cap must be a finite percentage greater than 0 and at most 100.",
    );
  }
  if (!["mean", "median", "stress"].includes(input.basis)) {
    problems.push("Volume basis must be mean, median, or stress.");
  }
  if (
    input.maxPriceUsd !== undefined &&
    input.maxPriceUsd !== null &&
    (!isValidPrice(input.maxPriceUsd) || input.maxPriceUsd > MAX_PRICE_USD)
  ) {
    problems.push("Maximum price, when given, must be a finite number greater than zero and at most $1 billion.");
  }
  return problems;
}

function sensitivityRow(
  basis: VolumeBasis,
  dailyVolumeUsd: number | null,
  input: ProposalInput,
  usable: boolean,
): SensitivityRow {
  if (!usable || dailyVolumeUsd === null || dailyVolumeUsd <= 0) {
    return {
      basis,
      dailyVolumeUsd,
      dailyCapacityUsd: null,
      maxBudgetUsd: null,
      minimumDaysNeeded: null,
    };
  }
  const dailyCapacityUsd = dailyVolumeUsd * (input.participationCapPct / 100);
  return {
    basis,
    dailyVolumeUsd,
    dailyCapacityUsd,
    maxBudgetUsd: dailyCapacityUsd * input.durationDays,
    minimumDaysNeeded: minimumDaysFor(input.budgetUsd, dailyCapacityUsd),
  };
}

/**
 * Assess a buyback proposal against a token snapshot.
 *
 * When `includedPoolAddresses` is given and is not the full pool set, the
 * daily series is recomputed from just those pools (see aggregatePools for
 * missing/partial day rules). Otherwise `token.daily` is used as supplied:
 * the canonical material-pool aggregate is already null for any day a
 * material pool is missing, so full-set days are missing, never partial.
 */
export function assessProposal(
  token: TokenSnapshot,
  input: ProposalInput,
  includedPoolAddresses?: string[],
): Assessment {
  const reasons: string[] = [];
  const dates = token.daily.map((d) => d.date);

  let dailyUsed: DailyPoint[];
  let partialDays: string[];

  const allAddresses = token.pools.map((p) => p.address);
  const isFullSet =
    includedPoolAddresses !== undefined &&
    includedPoolAddresses.length === allAddresses.length &&
    allAddresses.every((a) => includedPoolAddresses.includes(a));

  if (includedPoolAddresses !== undefined && !isFullSet) {
    const selected = token.pools.filter((p) =>
      includedPoolAddresses.includes(p.address),
    );
    const unknown = includedPoolAddresses.filter(
      (a) => !allAddresses.includes(a),
    );
    if (unknown.length > 0) {
      reasons.push(
        `Ignored ${unknown.length} unknown pool address(es) not present in the snapshot.`,
      );
    }
    if (selected.length === 0) {
      reasons.push("No pools are included, so there is no volume to assess.");
    }
    ({ daily: dailyUsed, partialDays } = aggregatePools(selected, dates));
  } else {
    dailyUsed = token.daily;
    partialDays = [];
  }

  const missingDays = dailyUsed
    .filter((d) => !isValidVolume(d.volumeUsd))
    .map((d) => d.date);
  const daysUsed = dailyUsed.length - missingDays.length;

  const meanDailyVolumeUsd = dailyVolumeBasis(dailyUsed, "mean");
  const medianDailyVolumeUsd = dailyVolumeBasis(dailyUsed, "median");
  const stressDailyVolumeUsd = dailyVolumeBasis(dailyUsed, "stress");
  const basisDailyVolumeUsd =
    input.basis === "mean"
      ? meanDailyVolumeUsd
      : input.basis === "median"
        ? medianDailyVolumeUsd
        : input.basis === "stress"
          ? stressDailyVolumeUsd
          : null;

  // Price screen is computed whenever a valid cap is given, even when the
  // volume verdict fails closed: it is descriptive, not a verdict input
  // (except the snapshot-above-cap rule documented in the header).
  let priceScreen: PriceScreen | null = null;
  if (isValidPrice(input.maxPriceUsd)) {
    const maxPriceUsd = input.maxPriceUsd;
    const closes = dailyUsed
      .map((d) => d.closeUsd)
      .filter(isValidPrice);
    const within = closes.filter(
      (c) => c <= maxPriceUsd * (1 + RELATIVE_EPSILON),
    ).length;
    const snapshotPriceUsd = isValidPrice(token.priceUsd)
      ? token.priceUsd
      : null;
    priceScreen = {
      maxPriceUsd,
      snapshotPriceUsd,
      snapshotWithinCap:
        snapshotPriceUsd === null
          ? null
          : snapshotPriceUsd <= maxPriceUsd * (1 + RELATIVE_EPSILON),
      closedDaysWithClose: closes.length,
      closedDaysWithinCap: within,
      shareWithinCapPct:
        closes.length === 0 ? null : (within / closes.length) * 100,
    };
  }

  const inputProblems = validateInput(input);
  const enoughDays = daysUsed >= MIN_VALID_DAYS;
  const usable = inputProblems.length === 0 && enoughDays;

  const sensitivity: SensitivityRow[] = [
    sensitivityRow("mean", meanDailyVolumeUsd, input, usable),
    sensitivityRow("median", medianDailyVolumeUsd, input, usable),
    sensitivityRow("stress", stressDailyVolumeUsd, input, usable),
  ];

  const base: Assessment = {
    verdict: "insufficient-data",
    reasons,
    basisDailyVolumeUsd,
    meanDailyVolumeUsd,
    medianDailyVolumeUsd,
    stressDailyVolumeUsd,
    dailyCapacityUsd: null,
    maxConsistentBudgetUsd: null,
    minimumDaysNeeded: null,
    requiredParticipationPct: null,
    daysUsed,
    missingDays,
    partialDays,
    sensitivity,
    priceScreen,
    dailyUsed,
  };

  if (inputProblems.length > 0) {
    reasons.push(...inputProblems);
    return base;
  }
  if (!enoughDays) {
    reasons.push(
      `Only ${daysUsed} of ${dailyUsed.length} closed days have usable DEX volume; at least ${MIN_VALID_DAYS} are required before a verdict is offered.`,
    );
    return base;
  }
  if (basisDailyVolumeUsd === null || basisDailyVolumeUsd <= 0) {
    reasons.push(
      `The ${input.basis} daily volume is zero or unavailable, so no participation capacity can be derived from it.`,
    );
    return base;
  }

  const dailyCapacityUsd =
    basisDailyVolumeUsd * (input.participationCapPct / 100);
  const maxConsistentBudgetUsd = dailyCapacityUsd * input.durationDays;
  const minimumDaysNeeded = minimumDaysFor(input.budgetUsd, dailyCapacityUsd);
  const requiredParticipationPct =
    (input.budgetUsd / (input.durationDays * basisDailyVolumeUsd)) * 100;

  const fitsVolume = budgetFitsCapacity(input.budgetUsd, maxConsistentBudgetUsd);
  const snapshotAboveCap = priceScreen?.snapshotWithinCap === false;

  if (fitsVolume) {
    reasons.push(
      `Budget fits within a ${input.participationCapPct}% participation cap over ${input.durationDays} ${dayWord(input.durationDays)} on the ${input.basis} basis. This is arithmetic consistency with historical DEX volume, not a guarantee of execution.`,
    );
  } else {
    reasons.push(
      `Budget exceeds what a ${input.participationCapPct}% participation cap allows over ${input.durationDays} ${dayWord(input.durationDays)} on the ${input.basis} basis; at that cap it would need at least ${minimumDaysNeeded} ${dayWord(minimumDaysNeeded)}, or a participation share of about ${requiredParticipationPct.toFixed(2)}% of ${input.basis} daily volume.`,
    );
  }
  if (snapshotAboveCap) {
    reasons.push(
      "The captured price was already above the proposal's own maximum price, so the terms did not permit starting at that captured price. The closed-day close screen is informative only and does not change this.",
    );
  }
  if (partialDays.length > 0) {
    reasons.push(
      `${partialDays.length} ${dayWord(partialDays.length)} ${partialDays.length === 1 ? "is" : "are"} partial: some included pools reported no usable volume, so those daily totals understate the included pools' volume.`,
    );
  }
  if (missingDays.length > 0) {
    reasons.push(
      `${missingDays.length} closed ${dayWord(missingDays.length)} had no usable volume and were excluded, not treated as zero.`,
    );
  }

  return {
    ...base,
    verdict: fitsVolume && !snapshotAboveCap ? "consistent" : "inconsistent",
    dailyCapacityUsd,
    maxConsistentBudgetUsd,
    minimumDaysNeeded,
    requiredParticipationPct,
  };
}
