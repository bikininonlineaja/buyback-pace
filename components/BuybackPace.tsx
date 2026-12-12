"use client";

import { useEffect, useMemo, useState } from "react";
import {
  assessProposal,
  budgetFitsCapacity,
  MAX_BUDGET_USD,
  MAX_PRICE_USD,
  parseProposalNumber,
  windowIsStale,
  type Assessment,
} from "@/lib/calc";
import type { ProposalInput, SnapshotFile, TokenSnapshot, VolumeBasis } from "@/lib/types";
import VolumeChart from "./VolumeChart";
import { LIMITATIONS, proposalMarkdown, provenanceJson } from "@/lib/export";
import {
  BASIS_LABEL,
  VERDICT_LABEL,
  days,
  int,
  pct,
  shortAddress,
  usdCompact,
  usdFull,
  usdPrice,
  utcDate,
  utcStamp,
} from "./format-ui";

const BASES: VolumeBasis[] = ["mean", "median", "stress"];
const BASIS_NOTE: Record<VolumeBasis, string> = {
  mean: "The average closed day. Over the duration it is the aggregate only if this distribution repeated; spike days pull it up.",
  median: "The middle closed day. Over the duration this is a typical-day scenario, not an expected total.",
  stress: "50% of the median day — would the proposal still fit if a typical day printed half its usual volume?",
};
const BASIS_DEF: Record<VolumeBasis, string> = {
  mean: "average closed day",
  median: "middle closed day",
  stress: "50% of the median",
};
const DURATION_PRESETS = [90, 180, 365, 730];
const CAP_PRESETS = [2, 5, 10];
const PRESET_ORDER = ["ORCA", "JUP", "RAY"];

/** Round down to two significant figures, so a suggested budget never
 *  quietly exceeds the capacity it was sized from. */
function roundDown2(n: number): number {
  const mag = 10 ** (Math.floor(Math.log10(n)) - 1);
  return Math.max(1, Math.floor(n / mag) * mag);
}

/**
 * The demo budget is read out of the data, not typed into the code: roughly
 * the largest budget the *mean* basis would allow at these terms. That is
 * exactly the number a proposal author would be tempted to quote — and the
 * median and stress readings then show what it rests on.
 */
function suggestedBudget(token: TokenSnapshot, durationDays: number, capPct: number): number {
  try {
    const probe = assessProposal(
      token,
      { budgetUsd: 1, durationDays, participationCapPct: capPct, basis: "mean", maxPriceUsd: null },
      token.pools.map((p) => p.address),
    );
    if (probe.maxConsistentBudgetUsd && probe.maxConsistentBudgetUsd > 0) {
      return roundDown2(probe.maxConsistentBudgetUsd);
    }
  } catch {
    /* fall through to the plainly hypothetical default */
  }
  return 10_000_000;
}


export default function BuybackPace({ snapshot }: { snapshot: SnapshotFile }) {
  const presets = useMemo(() => {
    const ordered = PRESET_ORDER.map((s) => snapshot.tokens.find((t) => t.symbol === s)).filter(
      (t): t is TokenSnapshot => Boolean(t),
    );
    const rest = snapshot.tokens.filter((t) => !ordered.includes(t));
    return [...ordered, ...rest];
  }, [snapshot]);

  const initial = presets[0];
  const [selection, setSelection] = useState<string>(initial?.symbol ?? "");
  const [customToken, setCustomToken] = useState<TokenSnapshot | null>(null);
  const [customCapturedAt, setCustomCapturedAt] = useState<string | null>(null);
  const [mint, setMint] = useState("");
  const [fetching, setFetching] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [budget, setBudget] = useState(() =>
    initial ? suggestedBudget(initial, 730, 2).toLocaleString("en-US") : "10,000,000",
  );
  const [budgetTouched, setBudgetTouched] = useState(false);
  const [duration, setDuration] = useState("730");
  const [cap, setCap] = useState("2");
  const [basis, setBasis] = useState<VolumeBasis>("median");
  const [maxPrice, setMaxPrice] = useState("");
  const [included, setIncluded] = useState<string[]>(() => initial?.pools.map((p) => p.address) ?? []);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  // Set only after mount, so server and first client render always agree.
  const [mountedAt, setMountedAt] = useState<Date | null>(null);
  useEffect(() => setMountedAt(new Date()), []);

  const isCustom = selection === "custom" && customToken !== null;
  const token: TokenSnapshot | undefined = isCustom
    ? customToken
    : (presets.find((t) => t.symbol === selection) ?? initial);

  if (!token) {
    return (
      <main className="shell">
        <p className="empty-note">The snapshot contains no tokens, so there is nothing honest to show.</p>
      </main>
    );
  }

  const activeToken: TokenSnapshot = token; // narrowed copy for hoisted handlers
  const sourceLabel = isCustom ? "Live fetch" : "Snapshot";
  const capturedAt = (isCustom && customCapturedAt) || token.provenance.capturedAt || snapshot.capturedAt;
  const includedHere = included.filter((a) => token.pools.some((p) => p.address === a));

  /* ---- inputs, validated before the core ever sees them ---- */
  const budgetUsd = parseProposalNumber(budget);
  const durationDays = parseProposalNumber(duration);
  const capPct = parseProposalNumber(cap);
  const maxPriceUsd = maxPrice.trim() === "" ? null : parseProposalNumber(maxPrice);
  const errors = {
    budget: !(budgetUsd > 0 && budgetUsd <= MAX_BUDGET_USD) ? "Enter a budget above $0, at most $1 trillion." : null,
    duration:
      !Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3650
        ? "Whole days, 1 to 3,650."
        : null,
    cap: !(capPct > 0 && capPct <= 100) ? "A cap above 0% and at most 100%." : null,
    maxPrice:
      maxPriceUsd !== null && !(maxPriceUsd > 0 && maxPriceUsd <= MAX_PRICE_USD)
        ? "Leave blank, or enter a price above $0 and at most $1 billion."
        : null,
  };
  const input: ProposalInput | null = Object.values(errors).some(Boolean)
    ? null
    : { budgetUsd, durationDays, participationCapPct: capPct, basis, maxPriceUsd };

  let assessment: Assessment | null = null;
  let calcError: string | null = null;
  if (input) {
    try {
      assessment = assessProposal(token, input, includedHere);
    } catch (e) {
      calcError = e instanceof Error ? e.message : "The check could not be run on these terms.";
    }
  }

  // If the captured price already breaks the proposal's own cap, that is the
  // headline reason — even when the volume arithmetic happens to fit.
  const orderedReasons = (() => {
    if (!assessment) return [];
    const reasons = [...assessment.reasons];
    if (assessment.priceScreen?.snapshotWithinCap === false) {
      const i = reasons.findIndex((r) => r.toLowerCase().includes("maximum price"));
      if (i > 0) reasons.unshift(reasons.splice(i, 1)[0]);
    }
    return reasons;
  })();

  function adoptToken(t: TokenSnapshot, sel: string) {
    setSelection(sel);
    setIncluded(t.pools.map((p) => p.address));
    setCopied(false);
    if (!budgetTouched) {
      const d = Number.isInteger(durationDays) && durationDays > 0 ? durationDays : 730;
      const c = capPct > 0 && capPct <= 100 ? capPct : 2;
      setBudget(suggestedBudget(t, d, c).toLocaleString("en-US"));
    }
  }

  function resetDemo() {
    const t = presets[0];
    if (!t) return;
    setDuration("730");
    setCap("2");
    setBasis("median");
    setMaxPrice("");
    setFetchError(null);
    setBudgetTouched(false);
    setBudget(suggestedBudget(t, 730, 2).toLocaleString("en-US"));
    setSelection(t.symbol);
    setIncluded(t.pools.map((p) => p.address));
  }

  async function fetchCustom() {
    if (fetching) return; // Enter and the button share this guard
    const m = mint.trim();
    if (!m) {
      setFetchError("Paste a Solana mint address first.");
      return;
    }
    setFetching(true);
    setFetchError(null);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 30_000);
    try {
      const res = await fetch(`/api/token?mint=${encodeURIComponent(m)}`, { signal: controller.signal });
      const data = (await res.json().catch(() => null)) as {
        token?: TokenSnapshot;
        live?: boolean;
        capturedAt?: string;
        error?: string;
        message?: string;
      } | null;
      if (!res.ok || !data?.token) {
        setFetchError(
          data?.message ||
            (res.status === 429
              ? "Rate limit reached — wait a moment and try again."
              : res.status === 503
                ? "Live lookup is unavailable on this deployment. The snapshot tokens still work."
                : res.status === 422
                  ? "That mint does not have enough material Solana DEX history to judge."
                  : data?.error || `Fetch failed (${res.status}).`),
        );
        return;
      }
      setCustomToken(data.token);
      setCustomCapturedAt(data.capturedAt ?? data.token.provenance.capturedAt);
      adoptToken(data.token, "custom");
    } catch (e) {
      setFetchError(
        e instanceof Error && e.name === "AbortError"
          ? "The live lookup timed out. The snapshot tokens still work."
          : "Could not reach the token service. The snapshot tokens still work.",
      );
    } finally {
      window.clearTimeout(timer);
      setFetching(false);
    }
  }

  const exportOpts = {
    capturedAt,
    source: isCustom ? "CoinGecko Pro API onchain (Solana DEX pools and daily pool OHLCV)" : snapshot.source,
    snapshotOrLive: isCustom ? "live API fetch" : "committed snapshot (not live)",
    includedPoolAddresses: includedHere,
  };

  async function copyAppendix() {
    if (!input || !assessment) return;
    const text = proposalMarkdown(activeToken, input, assessment, exportOpts);
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
      ta.remove();
    }
    setCopied(ok);
    setCopyFailed(!ok);
    if (ok) window.setTimeout(() => setCopied(false), 2600);
  }

  function downloadJson() {
    if (!input || !assessment) return;
    const text = provenanceJson(activeToken, input, assessment, exportOpts);
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `buyback-pace-${activeToken.symbol.toLowerCase()}-${basis}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const stale = mountedAt !== null && windowIsStale(token.provenance.windowEnd, mountedAt);
  const hypotheticalCase =
    !isCustom &&
    !budgetTouched &&
    durationDays === 730 &&
    capPct === 2 &&
    maxPrice.trim() === "" &&
    includedHere.length === token.pools.length;

  return (
    <main className="shell">
      <header className="masthead">
        <div className="dateline">
          <span>The pre-vote examination</span>
          <span className="dateline-mid">Solana DEX only · Closed UTC days</span>
          <a href="https://www.coingecko.com" target="_blank" rel="noreferrer">
            Data by CoinGecko API
          </a>
        </div>
        <div className="masthead-top">
          <span className="wordmark">
            Buyback <em>Pace</em>
          </span>
          <span className="masthead-meta">
            For DAO treasuries
            <br />
            &amp; the people who vote
          </span>
        </div>
        <div className="hero">
          <div className="hero-copy">
            <p className="hero-eyebrow">
              <span aria-hidden="true">§</span> Arithmetic, examined before the vote
            </p>
            <h1>
              Can this buyback keep all of its <em>promises</em> at once?
            </h1>
            <p className="standfirst">
              Budget, deadline, participation cap and max price — checked against closed-day Solana DEX
              volume, before anyone votes on numbers that do not close.
            </p>
            <p className="hero-assurances">
              <span>No forecast</span>
              <span>No execution</span>
              <span>Provenance shown</span>
            </p>
          </div>
          <CaseFile
            assessment={assessment}
            input={input}
            symbol={token.symbol}
            basis={basis}
            sourceLabel={sourceLabel}
            capturedAt={capturedAt}
            hypothetical={hypotheticalCase}
          />
        </div>
      </header>

      <div className="workspace">
        {/* ============ verdict first, so the answer is never below the fold ============ */}
        <section className="verdict-panel">
          <p className="visually-hidden" aria-live="polite">
            {assessment
              ? `${VERDICT_LABEL[assessment.verdict]} on the ${BASIS_LABEL[basis].toLowerCase()} basis${assessment.minimumDaysNeeded !== null ? `, minimum ${days(assessment.minimumDaysNeeded)} days` : ""}.`
              : "Check the proposal terms."}
          </p>
          <p className="kicker">
            01 — The check · {token.symbol} · {BASIS_LABEL[basis]} basis · {sourceLabel},{" "}
            {utcStamp(capturedAt)}
          </p>

          {stale ? (
            <p className="stale-badge">
              Dated data — this window ended {utcDate(token.provenance.windowEnd)} and is stale for a live
              decision; it stays valid as a reproducible example.
            </p>
          ) : null}

          {!assessment ? (
            <>
              <p className="stamp stamp-neutral">Check the terms</p>
              <p className="verdict-reason">
                {calcError ?? "One of the proposal terms is not a usable number yet. Fix it and the verdict returns."}
              </p>
            </>
          ) : (
            <>
              <div className="verdict-head">
                <p key={`${token.symbol}-${basis}-${assessment.verdict}`} className={`stamp stamp-${assessment.verdict}`}>{VERDICT_LABEL[assessment.verdict]}</p>
                <div>
                  <p className="verdict-reason">
                    {orderedReasons[0] ??
                      (assessment.verdict === "insufficient-data"
                        ? "The closed-day data is too thin to judge this proposal."
                        : "Judged on the terms and pools shown here.")}
                  </p>
                  {orderedReasons.length > 1 ? (
                    <ul className="verdict-more">
                      {orderedReasons.slice(1).map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              </div>

              <Timeline assessment={assessment} input={input!} symbol={token.symbol} />

              <dl className="key-figures">
                <div>
                  <dt>Largest budget that fits</dt>
                  <dd title={usdFull(assessment.maxConsistentBudgetUsd)}>
                    {usdCompact(assessment.maxConsistentBudgetUsd)}
                  </dd>
                  <p>at this cap and deadline</p>
                </div>
                <div>
                  <dt>Minimum days needed</dt>
                  <dd>{days(assessment.minimumDaysNeeded)}</dd>
                  <p>for the budget as written</p>
                </div>
                <div>
                  <dt>Daily capacity</dt>
                  <dd title={usdFull(assessment.dailyCapacityUsd)}>{usdCompact(assessment.dailyCapacityUsd)}</dd>
                  <p>
                    {pct(capPct, capPct % 1 ? 2 : 0)} of {usdCompact(assessment.basisDailyVolumeUsd)} a day
                  </p>
                </div>
                <div>
                  <dt>Participation required</dt>
                  <dd>{pct(assessment.requiredParticipationPct)}</dd>
                  <p>every day, to finish on time</p>
                </div>
              </dl>
              <p className="fineprint">
                {assessment.daysUsed} closed days used
                {assessment.missingDays.length ? ` · ${assessment.missingDays.length} missing` : ""}
                {assessment.partialDays.length ? ` · ${assessment.partialDays.length} partial` : ""} ·
                historical volume is not depth, and not future liquidity.
              </p>
            </>
          )}
        </section>

        {/* ============ controls ============ */}
        <section className="controls" aria-label="Proposal terms">
          <h2 className="controls-title">
            <span>Proposal terms</span>
            <button type="button" className="text-button" onClick={resetDemo}>
              Reset demo
            </button>
          </h2>

          <div className="field">
            <span className="field-label" id="token-label">
              Token
            </span>
            <div className="segmented" role="group" aria-labelledby="token-label">
              {presets.map((t) => (
                <button
                  key={t.symbol}
                  type="button"
                  aria-pressed={!isCustom && token.symbol === t.symbol}
                  className={!isCustom && token.symbol === t.symbol ? "on" : ""}
                  onClick={() => adoptToken(t, t.symbol)}
                >
                  {t.symbol}
                </button>
              ))}
              {customToken ? (
                <button
                  type="button"
                  aria-pressed={isCustom}
                  className={isCustom ? "on" : ""}
                  onClick={() => adoptToken(customToken, "custom")}
                >
                  {customToken.symbol}
                </button>
              ) : null}
            </div>
            <p className="field-note">
              {token.name} · <span className="mono" title={token.mint}>{shortAddress(token.mint)}</span>
              {token.priceUsd !== null ? (
                <>
                  {" "}
                  · {usdPrice(token.priceUsd)}
                  {token.priceAsOf ? ` at ${utcStamp(token.priceAsOf)}` : ""}
                </>
              ) : null}
              <br />
              <strong>{sourceLabel}</strong> — captured {utcStamp(capturedAt)}
              {isCustom ? "." : ", not live."}
            </p>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="budget">
              Budget
            </label>
            <div className="affix">
              <span aria-hidden="true">$</span>
              <input
                id="budget"
                className="mono"
                inputMode="decimal"
                value={budget}
                aria-invalid={Boolean(errors.budget)}
                aria-describedby={errors.budget ? "budget-error" : undefined}
                onChange={(e) => {
                  setBudget(e.target.value);
                  setBudgetTouched(true);
                }}
                onBlur={() => {
                  if (budgetUsd > 0) setBudget(budgetUsd.toLocaleString("en-US", { maximumFractionDigits: 2 }));
                }}
              />
            </div>
            {errors.budget ? (
              <p className="field-error" id="budget-error">{errors.budget}</p>
            ) : (
              <p className="field-note">
                {budgetTouched
                  ? "Your figure. Everything below re-judges it."
                  : "Hypothetical starting budget, sized from what mean closed-day volume would allow. Edit it."}
              </p>
            )}
          </div>

          <div className="field">
            <label className="field-label" htmlFor="duration">
              Deadline
            </label>
            <div className="chips">
              {DURATION_PRESETS.map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={durationDays === d}
                  className={durationDays === d ? "on" : ""}
                  onClick={() => setDuration(String(d))}
                >
                  {d === 365 ? "1 yr" : d === 730 ? "2 yrs" : `${d}d`}
                </button>
              ))}
              <span className="affix affix-small">
                <input
                  id="duration"
                  className="mono"
                  inputMode="numeric"
                  value={duration}
                  aria-invalid={Boolean(errors.duration)}
                  aria-describedby={errors.duration ? "duration-error" : undefined}
                  onChange={(e) => setDuration(e.target.value)}
                />
                <span>days</span>
              </span>
            </div>
            {errors.duration ? <p className="field-error" id="duration-error">{errors.duration}</p> : null}
          </div>

          <div className="field">
            <label className="field-label" htmlFor="cap">
              Participation cap
            </label>
            <div className="chips">
              {CAP_PRESETS.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-pressed={capPct === c}
                  className={capPct === c ? "on" : ""}
                  onClick={() => setCap(String(c))}
                >
                  {c}%
                </button>
              ))}
              <span className="affix affix-small">
                <input
                  id="cap"
                  className="mono"
                  inputMode="decimal"
                  value={cap}
                  aria-invalid={Boolean(errors.cap)}
                  aria-describedby={errors.cap ? "cap-error" : undefined}
                  onChange={(e) => setCap(e.target.value)}
                />
                <span>%</span>
              </span>
            </div>
            {errors.cap ? (
              <p className="field-error" id="cap-error">{errors.cap}</p>
            ) : (
              <p className="field-note">The most of a day&rsquo;s DEX volume the buyback may be.</p>
            )}
          </div>

          <div className="field">
            <span className="field-label" id="basis-label">
              Volume basis
            </span>
            <div className="segmented" role="group" aria-labelledby="basis-label">
              {BASES.map((b) => (
                <button
                  key={b}
                  type="button"
                  aria-pressed={basis === b}
                  className={basis === b ? "on" : ""}
                  onClick={() => setBasis(b)}
                >
                  {BASIS_LABEL[b]}
                </button>
              ))}
            </div>
            <p className="field-note">{BASIS_NOTE[basis]}</p>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="mint">
              Or a custom Solana mint
            </label>
            <div className="mint-row">
              <input
                id="mint"
                className="mono"
                value={mint}
                onChange={(e) => setMint(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void fetchCustom();
                }}
                placeholder="Mint address"
                aria-invalid={Boolean(fetchError)}
                aria-describedby={fetchError ? "mint-error" : undefined}
                autoComplete="off"
                spellCheck={false}
              />
              <button type="button" className="button" onClick={() => void fetchCustom()} disabled={fetching}>
                {fetching ? "Fetching…" : "Fetch"}
              </button>
            </div>
            {fetchError ? (
              <p className="field-error" id="mint-error" role="alert">
                {fetchError}
              </p>
            ) : (
              <p className="field-note">Fetched live from CoinGecko DEX data, then judged the same way.</p>
            )}
          </div>

          <div className="field">
            <label className="field-label" htmlFor="max-price">
              Max price <span className="optional">optional</span>
            </label>
            <div className="affix">
              <span aria-hidden="true">$</span>
              <input
                id="max-price"
                className="mono"
                inputMode="decimal"
                value={maxPrice}
                placeholder={token.priceUsd !== null ? `e.g. ${usdPrice(token.priceUsd).replace("$", "")}` : "No cap"}
                aria-invalid={Boolean(errors.maxPrice)}
                aria-describedby={errors.maxPrice ? "max-price-error" : undefined}
                onChange={(e) => setMaxPrice(e.target.value)}
              />
            </div>
            {errors.maxPrice ? (
              <p className="field-error" id="max-price-error">{errors.maxPrice}</p>
            ) : (
              <p className="field-note">Screened against closed-day closes. A screen, not a forecast.</p>
            )}
          </div>
        </section>

        {/* ============ the evidence ============ */}
        <div className="evidence">
          {assessment && input ? (
            <>
              <Sensitivity
                assessment={assessment}
                input={input}
                onBasis={setBasis}
              />

              {assessment.priceScreen ? (
                <section className="panel">
                  <h2>Max-price screen</h2>
                  <dl className="screen-figures">
                    <div>
                      <dt>Cap</dt>
                      <dd>{usdPrice(assessment.priceScreen.maxPriceUsd)}</dd>
                    </div>
                    <div>
                      <dt>{isCustom ? "Fetched" : "Snapshot"} price</dt>
                      <dd>{usdPrice(assessment.priceScreen.snapshotPriceUsd)}</dd>
                      <p>
                        {assessment.priceScreen.snapshotWithinCap === null
                          ? "no price to compare"
                          : assessment.priceScreen.snapshotWithinCap
                            ? "within the cap"
                            : "above the cap"}
                      </p>
                    </div>
                    <div>
                      <dt>Closed days within cap</dt>
                      <dd>
                        {assessment.priceScreen.closedDaysWithinCap}
                        <span className="of"> / {assessment.priceScreen.closedDaysWithClose}</span>
                      </dd>
                      <p>{pct(assessment.priceScreen.shareWithinCapPct, 1)} of days with a close</p>
                    </div>
                  </dl>
                  <p className="fineprint">
                    Close-based only. It says where closed days ended, not where the price will trade during
                    the programme.
                  </p>
                </section>
              ) : null}

              <section className="panel">
                <div className="panel-head">
                  <h2>The volume behind the verdict</h2>
                  <p>
                    {assessment.dailyUsed.length} closed UTC days
                    {assessment.dailyUsed.length
                      ? ` · ${utcDate(assessment.dailyUsed[0].date)} – ${utcDate(assessment.dailyUsed[assessment.dailyUsed.length - 1].date)}`
                      : ""}
                  </p>
                </div>
                <VolumeChart
                  daily={assessment.dailyUsed}
                  mean={assessment.meanDailyVolumeUsd}
                  median={assessment.medianDailyVolumeUsd}
                  partialDays={assessment.partialDays}
                  symbol={token.symbol}
                />
                <p className="fineprint">
                  Mean {usdFull(assessment.meanDailyVolumeUsd)} a day · median{" "}
                  {usdFull(assessment.medianDailyVolumeUsd)} · stress {usdFull(assessment.stressDailyVolumeUsd)}.
                  When those three disagree, the answer depends on how much the terms rely on above-median and
                  spike days.
                </p>
              </section>
            </>
          ) : null}

          <section className="panel">
            <div className="panel-head">
              <h2>Pools in the volume</h2>
              <p>
                {includedHere.length} of {token.pools.length} material pools included ·{" "}
                {token.coverage.poolsConsidered} considered
                {token.coverage.materialSharePct !== null
                  ? ` · original material set ${pct(token.coverage.materialSharePct, 1)} of considered volume`
                  : ""}
              </p>
            </div>
            {token.pools.length === 0 ? (
              <p className="empty-note">No material pools in this data.</p>
            ) : (
              <ul className="pools">
                {token.pools.map((p) => {
                  const on = includedHere.includes(p.address);
                  return (
                    <li key={p.address} className={on ? "" : "pool-off"}>
                      <label>
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={(e) =>
                            setIncluded((prev) =>
                              e.target.checked
                                ? [...new Set([...prev, p.address])]
                                : prev.filter((a) => a !== p.address),
                            )
                          }
                        />
                        <span className="pool-name">
                          {p.name}
                          <small>
                            {p.dex} ·{" "}
                            <span className="mono" title={p.address}>
                              {shortAddress(p.address)}
                            </span>
                            {p.missingDays.length ? ` · ${p.missingDays.length} missing days` : ""}
                          </small>
                        </span>
                      </label>
                      <span className="pool-share">
                        <span className="share-track" aria-hidden="true">
                          <i style={{ width: `${Math.min(100, Math.max(0, p.sharePct))}%` }} />
                        </span>
                        <span className="mono">{pct(p.sharePct, 1)}</span>
                      </span>
                      <span className="pool-volume mono" title={usdFull(p.volume30dUsd)}>
                        {usdCompact(p.volume30dUsd)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="fineprint">
              Shares are of candidate-pool observed volume (subject to rounding), so material pools need not sum to 100%. Untick a pool and
              the whole check reruns without it — a verdict that only survives with one pool included is worth
              knowing about before the vote.
            </p>
          </section>

          <section className="export-panel">
            <div>
              <h2>Put it in the proposal</h2>
              <p>
                The appendix carries the terms, all three bases, the pools, provenance and the limitations —
                so the verdict cannot be quoted without its conditions.
              </p>
            </div>
            <div className="export-actions">
              <button type="button" className="button button-solid" onClick={() => void copyAppendix()} disabled={!assessment}>
                {copied ? "Copied" : "Copy proposal appendix"}
              </button>
              <button type="button" className="button" onClick={downloadJson} disabled={!assessment}>
                Download JSON
              </button>
            </div>
            {copyFailed ? <p role="alert">Copying failed in this browser — download the JSON instead.</p> : null}
          </section>

          <section className="appendix">
            <details>
              <summary>Methodology</summary>
              <div className="details-body">
                <p>
                  One question, answered with arithmetic: can the budget, deadline, participation cap and max
                  price all be true at once on recent closed-day Solana DEX volume?
                </p>
                <ul className="formulas mono">
                  <li>daily capacity = basis daily volume × participation cap</li>
                  <li>largest consistent budget = daily capacity × duration</li>
                  <li>minimum days = ceil(budget ÷ daily capacity)</li>
                  <li>participation required = budget ÷ (duration × basis daily volume)</li>
                </ul>
                <p>
                  Volume is the sum of the included material pools for each closed UTC day in the window. The
                  day in progress is never used. Mean is the average of those days, median the middle day, and
                  stress is 50% of the median. These are scenarios, not expected totals: the mean over the
                  duration is the aggregate only if the observed distribution repeated, while the median is a
                  typical-day run — comparing them shows how much the terms depend on above-median and spike
                  days. A returned zero is a zero-volume day; an absent candle is missing,
                  never imputed, and the material-pool aggregate is null for a day any material pool is missing.
                  Only a user-selected subset can be partial, and those days are flagged. Fewer than 20
                  usable closed days returns <em>insufficient data</em> instead of a confident number. A max
                  price never upgrades a verdict; if the captured price is already above the proposal&rsquo;s
                  own cap, the proposal is inconsistent because its terms did not permit starting at that
                  captured price.
                </p>
                <p>
                  The cap is applied to the basis day, not enforced day by day, so this is a consistency test
                  and not a simulation of trading. There is no slippage model, no price-impact model and no
                  forecast anywhere in it.
                </p>
              </div>
            </details>

            <details>
              <summary>Provenance</summary>
              <div className="details-body">
                <dl className="provenance">
                  <div>
                    <dt>Source</dt>
                    <dd>
                      <a href="https://www.coingecko.com" target="_blank" rel="noreferrer">
                        Data by CoinGecko API
                      </a>{" "}
                      — Solana DEX data. {sourceLabel}, captured {utcStamp(capturedAt)}.
                    </dd>
                  </div>
                  <div>
                    <dt>Window</dt>
                    <dd>
                      {token.provenance.windowStart} to {token.provenance.windowEnd} ·{" "}
                      {token.coverage.closedDays} closed UTC days · {token.coverage.daysWithVolume} with volume
                      {token.coverage.missingDays.length
                        ? ` · missing: ${token.coverage.missingDays.join(", ")}`
                        : ""}
                    </dd>
                  </div>
                  <div>
                    <dt>Mint</dt>
                    <dd className="mono break">{token.mint}</dd>
                  </div>
                  {token.provenance.endpoints.length ? (
                    <div>
                      <dt>Endpoints</dt>
                      <dd>
                        <ul className="mono break plain">
                          {token.provenance.endpoints.map((e) => (
                            <li key={e}>{e}</li>
                          ))}
                        </ul>
                      </dd>
                    </div>
                  ) : null}
                  {token.reconciliation ? (
                    <div>
                      <dt>Reconciliation</dt>
                      <dd>
                        {token.reconciliation.tokenVolume30dUsd !== null
                          ? `Token-level volume ${usdFull(token.reconciliation.tokenVolume30dUsd)} vs material pools ${usdFull(token.reconciliation.poolVolume30dUsd)} (${pct(token.reconciliation.differencePct, 1)} difference). `
                          : `Material pools ${usdFull(token.reconciliation.poolVolume30dUsd)} over the window. `}
                        {token.reconciliation.note}
                      </dd>
                    </div>
                  ) : null}
                  {token.provenance.notes.length ? (
                    <div>
                      <dt>Notes</dt>
                      <dd>
                        <ul className="plain">
                          {token.provenance.notes.map((n) => (
                            <li key={n}>{n}</li>
                          ))}
                        </ul>
                      </dd>
                    </div>
                  ) : null}
                  {token.provenance.exclusions.length ? (
                    <div>
                      <dt>Exclusions</dt>
                      <dd>
                        <ul className="plain">
                          {token.provenance.exclusions.map((n) => (
                            <li key={n}>{n}</li>
                          ))}
                        </ul>
                      </dd>
                    </div>
                  ) : null}
                </dl>
              </div>
            </details>

            <details>
              <summary>Limitations</summary>
              <div className="details-body">
                <ul>
                  {LIMITATIONS.map((l) => (
                    <li key={l}>{l}</li>
                  ))}
                </ul>
              </div>
            </details>
          </section>
        </div>
      </div>

      <footer className="footer">
        <p>
          <strong>Buyback Pace</strong> — a pre-vote consistency test, not an executor.{" "}
          {isCustom
            ? `This token was fetched live at ${utcStamp(capturedAt)}; the preset tokens are a snapshot captured ${utcStamp(snapshot.capturedAt)}.`
            : `Preset data is a snapshot captured ${utcStamp(snapshot.capturedAt)}, not a live feed.`}{" "}
          Solana DEX only. Historical volume is not depth or future liquidity, and nothing here is execution
          advice or a guarantee of completion.
        </p>
        <p>
          <a href="https://www.coingecko.com" target="_blank" rel="noreferrer">
            Data by CoinGecko API
          </a>
          . Verdicts and derived numbers are Buyback Pace calculations, not CoinGecko fields.
        </p>
      </footer>
    </main>
  );
}

/* ------------------------------------------------------------------ */

function CaseFile({
  assessment: a,
  input,
  symbol,
  basis,
  sourceLabel,
  capturedAt,
  hypothetical,
}: {
  assessment: Assessment | null;
  input: ProposalInput | null;
  symbol: string;
  basis: VolumeBasis;
  sourceLabel: string;
  capturedAt: string;
  hypothetical: boolean;
}) {
  const needed = a?.minimumDaysNeeded ?? null;
  const promised = input?.durationDays ?? null;
  const difference = needed !== null && promised !== null ? Math.ceil(needed) - promised : null;
  const daily = a?.dailyUsed ?? [];
  const values = daily.map((d) => d.volumeUsd).filter((v): v is number => v !== null && Number.isFinite(v));
  const max = values.length ? Math.max(...values) : 0;
  const basisVolume = a?.basisDailyVolumeUsd ?? null;
  const priceBlocked = a?.priceScreen?.snapshotWithinCap === false;
  const volumeFits = difference !== null && difference <= 0 && !priceBlocked;

  return (
    <aside className={volumeFits ? "case-file case-fits" : "case-file"} aria-label={`Case file for ${symbol} on the ${BASIS_LABEL[basis].toLowerCase()} basis`}>
      <div className="case-head">
        <span>{hypothetical ? "Hypothetical case" : "Case file"}</span>
        <span className="case-token">{symbol}</span>
        <span>{BASIS_LABEL[basis]} basis</span>
      </div>
      <div className="case-numbers">
        <div>
          <span className="case-label">Promised</span>
          <strong>{int(promised)}</strong>
          <span className="case-unit">days</span>
        </div>
        <span className="case-arrow" aria-hidden="true">→</span>
        <div className="case-required">
          <span className="case-label">Minimum at the cap</span>
          <strong>{days(needed)}</strong>
          <span className="case-unit">days</span>
        </div>
      </div>
      <p className={volumeFits ? "case-difference fits" : "case-difference"}>
        {priceBlocked
          ? "Captured price above the max price"
          : difference === null
            ? "Fix the terms to reopen the case"
            : difference > 0
              ? `+${int(difference)} days past the deadline`
              : `${int(-difference)} days to spare — on this basis`}
      </p>
      {daily.length && max > 0 ? (
        <figure className="fingerprint">
          <svg viewBox="0 0 360 72" preserveAspectRatio="none" role="img" aria-label={`${symbol} volume for ${daily.length} closed UTC days. The selected ${BASIS_LABEL[basis].toLowerCase()} basis is ${usdFull(basisVolume)} a day.`}>
            {daily.map((d, i) => {
              const slot = 360 / daily.length;
              const h = d.volumeUsd === null ? 5 : Math.max(2, (d.volumeUsd / max) * 64);
              return (
                <rect
                  key={d.date}
                  className={d.volumeUsd === null ? "fp-missing" : "fp-bar"}
                  x={i * slot + 1.5}
                  y={68 - h}
                  width={Math.max(3, slot - 3)}
                  height={h}
                  style={{ animationDelay: `${i * 18}ms` }}
                >
                  <title>{`${utcDate(d.date)} — ${d.volumeUsd === null ? "missing" : usdFull(d.volumeUsd)}`}</title>
                </rect>
              );
            })}
            {basisVolume !== null && basisVolume > 0 && basisVolume <= max ? (
              <line className="fp-basis" x1="0" x2="360" y1={68 - (basisVolume / max) * 64} y2={68 - (basisVolume / max) * 64} />
            ) : null}
            <line className="fp-base" x1="0" x2="360" y1="68.5" y2="68.5" />
          </svg>
          <figcaption>
            <span>{daily.length} closed UTC days, in full</span>
            <span className="fp-key">{BASIS_LABEL[basis]} {usdCompact(basisVolume)}/day</span>
          </figcaption>
        </figure>
      ) : null}
      <p className="case-source">
        {sourceLabel} · {utcStamp(capturedAt)} · Data by CoinGecko API
      </p>
    </aside>
  );
}

function Timeline({
  assessment: a,
  input,
  symbol,
}: {
  assessment: Assessment;
  input: ProposalInput;
  symbol: string;
}) {
  const needed = a.minimumDaysNeeded;
  if (needed === null || !Number.isFinite(needed)) {
    return (
      <p className="timeline-empty">
        No timeline can be drawn: the closed-day data does not support a daily capacity for {symbol} on this
        selection.
      </p>
    );
  }
  const scale = Math.max(input.durationDays, needed) * 1.04;
  const w = (n: number) => `${Math.min(100, (n / scale) * 100)}%`;
  const over = Math.ceil(needed) - input.durationDays;
  const fits = over <= 0;
  const priceBlocked = a.priceScreen?.snapshotWithinCap === false;

  return (
    <div className="timeline">
      <div className="timeline-row">
        <span className="timeline-label">Deadline promised</span>
        <span className="track">
          <i className="bar-deadline" style={{ width: w(input.durationDays) }} />
        </span>
        <span className="timeline-value mono">{int(input.durationDays)} days</span>
      </div>
      <div className="timeline-row">
        <span className="timeline-label">Minimum at the cap</span>
        <span className="track">
          <i className={fits ? "bar-fits" : "bar-over"} style={{ width: w(needed) }} />
          <b className="deadline-mark" style={{ left: w(input.durationDays) }} aria-hidden="true" />
        </span>
        <span className="timeline-value mono">{days(needed)} days</span>
      </div>
      <p className={fits ? "timeline-note note-fits" : "timeline-note note-over"}>
        {fits
          ? `Volume-wise, the budget fits inside the deadline at a ${pct(input.participationCapPct, input.participationCapPct % 1 ? 2 : 0)} cap, with ${int(-over)} days to spare — on this basis.${priceBlocked ? " The captured price was still above the max price, so the proposal is inconsistent." : ""}`
          : `${int(over)} days past the deadline. Something has to give: the budget, the deadline, or the cap.`}
      </p>
    </div>
  );
}

function Sensitivity({
  assessment: a,
  input,
  onBasis,
}: {
  assessment: Assessment;
  input: ProposalInput;
  onBasis: (b: VolumeBasis) => void;
}) {
  const mean = a.sensitivity.find((s) => s.basis === "mean")?.maxBudgetUsd ?? null;
  const stress = a.sensitivity.find((s) => s.basis === "stress")?.maxBudgetUsd ?? null;
  const gap = mean !== null && stress !== null ? mean - stress : null;
  const widest = Math.max(0, ...a.sensitivity.map((s) => s.maxBudgetUsd ?? 0));

  return (
    <section className="panel sensitivity">
      <div className="panel-head">
        <h2>One proposal, three answers</h2>
        <p>Volume only · same token, cap and deadline</p>
      </div>
      {gap !== null && gap > 0 ? (
        <p className="gap-line">
          The mean scenario allows <strong>{usdCompact(gap)} more</strong> than the stress scenario.
          How much rests on spike days repeating is the whole argument.
        </p>
      ) : null}
      <div className="sensitivity-grid">
        {BASES.map((b) => {
          const s = a.sensitivity.find((x) => x.basis === b);
          const selected = input.basis === b;
          const fits = s?.maxBudgetUsd != null ? budgetFitsCapacity(input.budgetUsd, s.maxBudgetUsd) : null;
          return (
            <article key={b} className={selected ? "basis-card selected" : "basis-card"}>
              <h3>
                {BASIS_LABEL[b]}
                {selected ? <span className="selected-tag">selected</span> : null}
              </h3>
              <p className="basis-figure" title={usdFull(s?.maxBudgetUsd)}>
                {usdCompact(s?.maxBudgetUsd)}
              </p>
              <p className="basis-caption">largest budget that fits · {BASIS_DEF[b]}</p>
              <span className="basis-track" aria-hidden="true">
                <i
                  className={fits ? "fits" : "over"}
                  style={{ width: widest && s?.maxBudgetUsd ? `${(s.maxBudgetUsd / widest) * 100}%` : "0%" }}
                />
              </span>
              <dl>
                <div>
                  <dt>Daily volume</dt>
                  <dd className="mono">{usdCompact(s?.dailyVolumeUsd)}</dd>
                </div>
                <div>
                  <dt>Capacity a day</dt>
                  <dd className="mono">{usdCompact(s?.dailyCapacityUsd)}</dd>
                </div>
                <div>
                  <dt>Minimum days</dt>
                  <dd className="mono">{days(s?.minimumDaysNeeded)}</dd>
                </div>
              </dl>
              <p className={fits === null ? "basis-fit" : fits ? "basis-fit fits" : "basis-fit over"}>
                {fits === null ? "Not enough data" : fits ? "Volume budget fits" : "Volume budget does not fit"}
              </p>
              {!selected ? (
                <button type="button" className="text-button" onClick={() => onBasis(b)}>
                  Judge on {BASIS_LABEL[b].toLowerCase()}
                </button>
              ) : null}
            </article>
          );
        })}
      </div>
    </section>
  );
}
