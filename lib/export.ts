/**
 * Proposal appendix exports: Markdown for humans voting on a proposal,
 * JSON for anyone who wants to recompute it. Both carry the same
 * limitations and provenance as the UI — an exported number must not be
 * able to shed its caveats.
 */

import type { Assessment } from "./calc";
import { MIN_VALID_DAYS } from "./calc";
import { formatDate, formatDays, formatPct, formatUsdFull, MISSING } from "./format";
import type { ProposalInput, TokenSnapshot } from "./types";

export interface ExportOptions {
  capturedAt: string;
  source: string;
  /** e.g. "committed snapshot" or "live API fetch". */
  snapshotOrLive: string;
  includedPoolAddresses?: string[];
}

export const LIMITATIONS: string[] = [
  "DEX material pools only: volume is the disclosed material-pool set (see pools and coverage), not all DEX activity; centralised-exchange volume is not included, so capacity is understated for tokens that trade mainly on CEXs and should not be quoted as total market capacity.",
  "Historical traded volume is not liquidity depth. This check makes no slippage, price-impact, or executable-price claim.",
  "No prediction: the last 30 closed UTC days may not resemble the execution window. A consistent verdict is arithmetic consistency with that window, not a guarantee the buyback can be completed.",
  "Reported DEX volume can include wash or incentivised trading; the participation cap is the proposal's own self-imposed limit, not a measured safe rate.",
  "The maximum-price screen uses daily closes and one snapshot price. Intraday prices can cross the cap on days whose close did not.",
  "A returned zero is a zero-volume day with no close; an absent candle is missing, never imputed. The material-pool aggregate day is null if any material pool is missing it, and missing days are excluded. Only when a user deselects pools can a selected-subset day be partial (summed from the reporting selected pools and flagged), which understates that subset's volume.",
  "Fees, treasury operations, taxes, and market-maker arrangements are out of scope.",
];

export const METHODOLOGY: string[] = [
  "Window: 30 closed UTC days of DEX volume. The current, still-open UTC day is never used.",
  "Pools: at most 10 candidates from CoinGecko's h24_volume_usd_desc listing (mint as base or quote); material pools are the smallest descending-30-day-volume set first reaching at least 95% of candidate volume, non-material candidates are named in provenance exclusions, and pool shares are shares of candidate volume.",
  `Fail closed: fewer than ${MIN_VALID_DAYS} valid volume days, a non-positive basis, or invalid inputs produce no verdict.`,
  "Bases are scenarios, not expected totals: mean x duration is the aggregate only if the observed 30-day distribution repeated; median x duration is a typical-day scenario and stress (50% of the median) a half-typical-day one. Comparing them exposes how much the terms depend on above-median and spike days.",
  "Daily capacity = basis daily volume x participation cap. Maximum consistent budget = daily capacity x duration. Minimum days = ceil(budget / daily capacity), whole days rounded up. Required participation = budget / (duration x basis daily volume).",
  "Maximum price never upgrades a verdict. If the snapshot price is already above the proposal's own cap, the proposal is inconsistent because its terms did not permit starting at that captured price; the closed-day close screen is informative only. The token aggregate close is the largest material pool's close, kept only when that pool's metadata contains the mint and its most recent candle was within 25% of the token price at capture.",
  "Capture rounding once (pool-day volumes to cents, closes to 8 decimal places, shares to 4); app arithmetic then runs at full precision on those stored values, with rounding only at display. Comparisons allow a relative tolerance of 1e-9, plus a half-cent allowance for a budget typed as the maximum displayed to cents. Missing days contribute zero only to observed-volume pool ranking and shares (subject to rounding); aggregate missing days stay null and are excluded from bases.",
];

const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

const VERDICT_LABEL: Record<Assessment["verdict"], string> = {
  consistent: "CONSISTENT with historical DEX volume",
  inconsistent: "INCONSISTENT with historical DEX volume",
  "insufficient-data": "INSUFFICIENT DATA — no verdict",
};

export function proposalMarkdown(
  token: TokenSnapshot,
  input: ProposalInput,
  assessment: Assessment,
  opts: ExportOptions,
): string {
  const a = assessment;
  const included = opts.includedPoolAddresses
    ? token.pools.filter((p) => opts.includedPoolAddresses!.includes(p.address))
    : token.pools;
  const lines: string[] = [];

  lines.push(
    `# Buyback Pace appendix — ${esc(token.symbol)} (${esc(token.name)})`,
    "",
    `**Verdict: ${VERDICT_LABEL[a.verdict]}**`,
    "",
    "A pre-vote consistency check of a buyback budget, deadline, and participation cap against recent historical DEX volume. Not a slippage estimate, not a price prediction, and not a guarantee of execution.",
    "",
    "## Why",
    "",
    ...a.reasons.map((r) => `- ${r}`),
    "",
    "## Proposal inputs",
    "",
    "| Input | Value |",
    "| --- | --- |",
    `| Token | ${esc(token.symbol)} — \`${token.mint}\` (Solana) |`,
    `| Budget | ${formatUsdFull(input.budgetUsd)} |`,
    `| Duration | ${formatDays(input.durationDays)} |`,
    `| Participation cap | ${formatPct(input.participationCapPct)} of daily DEX volume |`,
    `| Volume basis | ${input.basis}${input.basis === "stress" ? " (50% of median)" : ""} |`,
    `| Maximum price | ${input.maxPriceUsd ? formatUsdFull(input.maxPriceUsd) : "none given"} |`,
    "",
    "## Result",
    "",
    "| Measure | Value |",
    "| --- | --- |",
    `| Basis daily DEX volume | ${formatUsdFull(a.basisDailyVolumeUsd)} |`,
    `| Daily capacity at cap | ${formatUsdFull(a.dailyCapacityUsd)} |`,
    `| Maximum consistent budget | ${formatUsdFull(a.maxConsistentBudgetUsd)} |`,
    `| Minimum days needed at cap | ${formatDays(a.minimumDaysNeeded)} |`,
    `| Participation required by deadline | ${formatPct(a.requiredParticipationPct)} |`,
    `| Valid volume days | ${a.daysUsed} of ${a.dailyUsed.length} closed UTC days |`,
    `| Missing days | ${a.missingDays.length ? a.missingDays.join(", ") : "none"} |`,
    `| Partial days | ${a.partialDays.length ? a.partialDays.join(", ") : "none"} |`,
    "",
    "## Sensitivity (volume only)",
    "",
    "| Basis | Daily volume | Daily capacity | Max budget | Minimum days |",
    "| --- | --- | --- | --- | --- |",
    ...a.sensitivity.map(
      (s) =>
        `| ${s.basis}${s.basis === "stress" ? " (50% of median)" : ""} | ${formatUsdFull(s.dailyVolumeUsd)} | ${formatUsdFull(s.dailyCapacityUsd)} | ${formatUsdFull(s.maxBudgetUsd)} | ${formatDays(s.minimumDaysNeeded)} |`,
    ),
    "",
  );

  if (a.priceScreen) {
    const p = a.priceScreen;
    lines.push(
      "## Maximum-price screen (informative)",
      "",
      `- Cap: ${formatUsdFull(p.maxPriceUsd)}`,
      `- Snapshot price: ${formatUsdFull(p.snapshotPriceUsd)}${token.priceAsOf ? ` (as of ${token.priceAsOf})` : ""} — ${p.snapshotWithinCap === null ? "no snapshot price to compare" : p.snapshotWithinCap ? "within cap" : "ABOVE cap"}`,
      `- Closed-day closes at or below cap: ${p.closedDaysWithinCap} of ${p.closedDaysWithClose} (${formatPct(p.shareWithinCapPct, 1)})`,
      "- Daily closes only; intraday prices may have crossed the cap.",
      "",
    );
  }

  lines.push(
    "## Pools included",
    "",
    "| Pool | DEX | Address | 30d volume | Share |",
    "| --- | --- | --- | --- | --- |",
    ...(included.length
      ? included.map(
          (p) =>
            `| ${esc(p.name)} | ${esc(p.dex)} | \`${p.address}\` | ${formatUsdFull(p.volume30dUsd)} | ${formatPct(p.sharePct, 1)} |`,
        )
      : ["| none | — | — | — | — |"]),
    "",
    `Original material-set coverage: ${token.coverage.materialPoolCount} material pool(s) of ${token.coverage.poolsConsidered} considered${token.coverage.materialSharePct === null ? "" : `, ${formatPct(token.coverage.materialSharePct, 1)} of considered volume`}. Window ${formatDate(token.provenance.windowStart)} to ${formatDate(token.provenance.windowEnd)} (UTC, closed days only).`,
    "",
    "## Methodology",
    "",
    ...METHODOLOGY.map((m) => `- ${m}`),
    "",
    "## Limitations",
    "",
    ...LIMITATIONS.map((m) => `- ${m}`),
    "",
    "## Provenance",
    "",
    `- Data: ${opts.snapshotOrLive}, captured ${opts.capturedAt}`,
    `- Source: ${opts.source}`,
    ...token.provenance.endpoints.map((e) => `- Endpoint: \`${e}\``),
    ...token.provenance.notes.map((n) => `- Note: ${n}`),
    ...token.provenance.exclusions.map((n) => `- Exclusion: ${n}`),
    token.reconciliation
      ? `- Reconciliation: pool sum ${formatUsdFull(token.reconciliation.poolVolume30dUsd)} vs token-level ${formatUsdFull(token.reconciliation.tokenVolume30dUsd)} (${token.reconciliation.differencePct === null ? MISSING : formatPct(token.reconciliation.differencePct)}). ${token.reconciliation.note}`
      : "- Reconciliation: no independent token-level 30-day total was available.",
    "",
    "Data by CoinGecko API (https://www.coingecko.com), onchain DEX data. Verdicts and all derived numbers are Buyback Pace calculations, not CoinGecko fields.",
    "",
    "_Disclaimer: this appendix checks arithmetic consistency with historical DEX volume only. It is not financial advice, not a slippage or price-impact estimate, and not a guarantee that any buyback can be executed at any price or within any period._",
    "",
  );

  return lines.join("\n");
}

/** Machine-readable twin of the Markdown appendix, full precision. */
export function provenanceObject(
  token: TokenSnapshot,
  input: ProposalInput,
  assessment: Assessment,
  opts: ExportOptions,
) {
  return {
    schemaVersion: 1,
    tool: "buyback-pace",
    capturedAt: opts.capturedAt,
    source: opts.source,
    snapshotOrLive: opts.snapshotOrLive,
    attribution:
      "Data by CoinGecko API (https://www.coingecko.com), onchain DEX data. Verdicts and all derived numbers are Buyback Pace calculations, not CoinGecko fields.",
    disclaimer:
      "Arithmetic consistency with historical DEX volume only. Not financial advice, not a slippage or price-impact estimate, and not a guarantee of execution.",
    token: {
      symbol: token.symbol,
      name: token.name,
      mint: token.mint,
      network: "solana",
      priceUsd: token.priceUsd,
      priceAsOf: token.priceAsOf,
      coverage: token.coverage,
      reconciliation: token.reconciliation,
      provenance: token.provenance,
      pools: token.pools,
    },
    includedPoolAddresses:
      opts.includedPoolAddresses ?? token.pools.map((p) => p.address),
    input,
    assessment,
    methodology: METHODOLOGY,
    limitations: LIMITATIONS,
  };
}

/** Pretty-printed JSON string of provenanceObject(). */
export function provenanceJson(
  token: TokenSnapshot,
  input: ProposalInput,
  assessment: Assessment,
  opts: ExportOptions,
): string {
  return JSON.stringify(provenanceObject(token, input, assessment, opts), null, 2);
}
