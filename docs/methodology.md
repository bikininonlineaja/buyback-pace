# Methodology

Buyback Pace is a **pre-vote consistency checker** for a token-buyback
proposal. It asks one narrow question: can the proposal's budget, deadline,
self-imposed participation cap, and maximum price all be true at the same
time, judged against the token's recent Solana DEX volume from the CoinGecko
API?

It is not a DCA executor, a trading bot, or an execution simulator. It makes
**no claim about slippage, price impact, executable prices, wash trading,
future volume, or completion**. A "consistent" verdict means only that the
proposal's own numbers do not contradict the stated historical volume basis.

Data by CoinGecko API. Endpoint and rules references are in
[`rules-and-endpoints.md`](rules-and-endpoints.md).

## Window

- The window is the **30 most recent closed UTC calendar days** at capture
  time. The current, still-open UTC day is never included, even though the
  API returns a partial candle for it.
- Daily candles must open at 00:00 UTC; a candle that does not is ignored
  rather than shifted into a day.
- The bundled snapshot file is timestamped 2026-12-12T07:14:27Z (ORCA
  07:14:27Z, JUP 07:14:33Z, RAY 07:14:39Z) and covers
  **2026-11-12 to 2026-12-11 UTC** for ORCA, JUP, and RAY.
- Durations are calendar days. Where an example says "24 months", it means
  **730 days**, stated explicitly; there is no hidden month length.

## Pools: candidates, material pools, coverage

1. **Candidates** are up to **10 Solana pools per token**, taken from
   CoinGecko's top-pools-by-token listing sorted by `h24_volume_usd_desc` at
   capture time, keeping only pools where the mint is actually the base or
   quote token. `poolsConsidered` is this candidate count.
2. Daily OHLCV is fetched for every candidate (USD, see below).
3. **Material pools** are the smallest set of candidates, in descending
   30-day USD volume, whose cumulative volume first reaches **at least 95%
   of candidate 30-day volume**. `materialSharePct` is that cumulative share,
   and each pool's `sharePct` is its share of *candidate* observed volume, so
   material shares sum to `materialSharePct` subject to 4-decimal rounding —
   not to 100%. Missing days contribute zero only to this observed-volume
   ranking and these shares; they are never zero-filled in an aggregate day
   or a basis (below).
4. Non-material candidates are named, with their 30-day volume and share, in
   each token's provenance `exclusions`. Pools beyond the top 10 by 24-hour
   volume at capture were not fetched at all.

This is a coverage convention, not a claim that the material set is the whole
market. Because candidates are selected from **current** 24-hour activity, a
pool that traded heavily earlier in the window but was quiet at capture can be
absent, and a pool created or revived near capture can be present for only
part of the window. The capture-time check in provenance (candidate 24-hour
volume against the token record's 24-hour DEX volume) shows how much of that
day's activity the candidate list saw; it does not prove 30-day completeness.

Bundled snapshot coverage:

| Token | Material / considered | Material share of candidates | Candidate h24 vs token h24 at capture | Missing days |
|---|---|---|---|---|
| ORCA | 5 / 10 | 95.3101% | 99.60% | none |
| JUP | 7 / 10 | 96.3115% | 98.36% | none |
| RAY | 5 / 10 | 97.8107% | 97.95% | none |

`total_reserve_in_usd` is deliberately not a headline number: reserves are a
point-in-time stock across pools of very different quality, and this product's
arithmetic is about traded volume over time.

## Daily volume

- Pool OHLCV is requested as `ohlcv/day?aggregate=1&currency=usd&token=<mint>`.
  CoinGecko documents `currency=usd` as returning the OHLCV in USD and
  `token` (base, quote, or a token address) as selecting which token the
  chart is for, so the close is the mint's USD close whether the mint is the
  pool's base or quote. The response `meta` must actually contain the mint,
  otherwise no close is kept for that pool.
- Each pool day is stored in USD, rounded to cents. The aggregate day is the
  sum of the stored material-pool days, so the file re-adds exactly.
- Sanity, not proof: daily USD volumes are the same order of magnitude as the
  token record's 24-hour DEX volume, and the primary pool's latest close was
  checked against the token price at capture (below).

### Zero versus missing

`include_empty_intervals=true` is set. CoinGecko documents that intervals with
no swaps are skipped by default and that this flag fills gaps with
`volume = 0` and OHLC equal to the previous close. Therefore:

- a **returned 0** is recorded as a zero-volume day, with **no close** (the
  carried-forward previous close is not a traded close);
- an **absent candle** is missing (`null`), never imputed and never treated
  as zero;
- an aggregate day is `null` if any material pool is missing that day,
  because a partial sum would silently understate volume. This holds for the
  bundled snapshot and for a live custom mint alike.

Honest limit: the source cannot distinguish a true no-swap day from a tracking
gap it filled the same way. In this snapshot the only zero pool-days are the
JUP/USDC ZeroFi pool on 2026-12-08 and 2026-12-09, between days of roughly
$471k and $199k — recorded as the source reported them, and flagged here
rather than smoothed over. When a user deselects pools in the app, a day
summed from only some selected pools is listed as a partial day instead of
being hidden.

## Bases and arithmetic

Only complete, non-null aggregate days enter a basis; missing days reduce the
count and are shown, they are not zero-filled.

- **Mean** — arithmetic mean of valid daily volume. Spike days pull it up.
- **Median** — median of valid daily volume (for an even count, the mean of
  the two middle days). A typical day.
- **Stress** — **50% of the median**, not 50% of the mean. The median already
  discards spikes, so halving it asks whether the proposal still fits if a
  typical day prints only half its usual volume. It is a stated scenario, not
  a forecast or a confidence interval.

All three are scenarios, not expected totals. Mean x duration is the
aggregate only if the observed 30-day distribution, spike days included,
repeated at a similar rate. Median x duration is a run of typical days — it
is not the expected total of a real window, which would include above- and
below-median days — and stress is a half-typical-day run. The comparison is
the point: a proposal that fits only on the mean depends on above-median and
spike days showing up again.

With basis daily volume `V`, participation cap `c` (percent), budget `B`, and
duration `D` days:

- daily capacity `= V × c/100`
- maximum consistent budget `= V × c/100 × D`
- minimum days needed `= ceil(B / (V × c/100))` — whole days, rounded up, so
  a budget needing 30.1 days of capacity is reported as 31 days
- required participation `= B / (V × D) × 100` percent

A participation cap here is a share of the **historical basis volume**, fixed
for the arithmetic. In reality a cap is dynamic: the buyer's own trades add to
printed volume, other traders react, and volume on the day is only known after
the day. None of that is modelled.

**Fail closed:** fewer than **20 valid volume days** in the 30-day window, a
non-positive basis, or invalid inputs produce "insufficient data" with no
derived capacity, never a guess.

### Recomputed bundled-snapshot figures

Material pools only, 2026-11-12 to 2026-12-11 UTC, cap 2%, 730 days:

| Token | Mean / day | Median / day | 2% × 730d, mean | 2% × 730d, median | 2% × 730d, stress (50% of median) |
|---|---|---|---|---|---|
| ORCA | $731,817.46 | $536,648.25 | $10,684,534.88 | $7,835,064.52 | $3,917,532.26 |
| JUP | $4,475,120.92 | $3,985,383.22 | $65,336,765.47 | $58,186,595.01 | $29,093,297.51 |
| RAY | $3,917,193.47 | $3,345,057.59 | $57,191,024.59 | $48,837,840.81 | $24,418,920.41 |

These are arithmetic capacities under the stated basis, not amounts anyone
could necessarily buy. An earlier internal audit estimated ORCA at roughly
$11.08M / $8.25M / $4.12M; the recomputed figures are lower mainly because
this snapshot counts only material pools (95.3101% of candidate volume) over
this exact closed window, rather than a broader pool set. The audit numbers
are not used anywhere in the product.

## Maximum price: a close-based screen only

- The aggregate `closeUsd` is the daily USD close of the **largest material
  pool** (named in provenance), kept only when the pool's metadata contains
  the mint and its most recent returned candle was within 25% of the token
  price at capture; otherwise it is `null`. That most recent candle may be
  the still-open current day; it is used only for this sanity gate, never as
  window data. Zero-volume days have no close. All three
  bundled tokens passed, with a close on all 30 days.
- The screen reports how many closed days closed at or below the proposal's
  maximum price. A daily close says nothing about intraday prices, how much
  volume traded below the cap, or what a buyer would have paid; volume
  capacity is **not** haircut by the price screen, and the screen never
  upgrades a verdict.
- The one hard use of price: if a snapshot price exists and is already above
  the proposal's own cap, the terms did not permit starting at that captured
  price, and the verdict says so explicitly. Snapshot price is a point-in-time API
  field, not a quote.

## Reconciliation

No comparable CoinGecko 30-day DEX token total is claimed, so
`tokenVolume30dUsd` and `differencePct` are `null` with the reason recorded:
the onchain token record exposes 24-hour volume only, token OHLCV covers only
the most liquid pool, and coin-level market volume mixes centralized and
decentralized venues and is therefore not the same quantity. What is reported
instead is the capture-time 24-hour coverage check above, labelled as exactly
that.

## Rounding

Snapshot pool-day volumes are rounded to cents, closes to 8 decimal places,
and shares to 4 decimal places, once, at capture. App arithmetic then runs at
full precision on those stored values with no intermediate rounding; rounding
happens only at display. Comparisons allow a relative epsilon of 1e-9, plus a
half-cent allowance on budget-vs-capacity, so a budget typed as exactly the
maximum displayed to cents is not rejected by display rounding (and does not
gain a spurious extra day).

## Custom mints, fail closed

A custom mint must go through the same window, candidate, and material-pool
rules, server-side, and must fail closed: a malformed mint, no candidate
pools, any upstream failure (including one pool's OHLCV), or fewer than 20
valid closed days is an error or "insufficient data", not a partial snapshot
that understates volume. HTTP 429 is passed through without retries. The API
key stays in the server environment, is sent only as the documented header,
and never appears in a URL, the client, or a log. An unverified mint is only
ever described by what the API returns for that exact address — a familiar
symbol proves nothing.

Preset mints were cross-checked at capture against CoinGecko's own onchain
token record (address, symbol, and `coingecko_coin_id` asserted in the capture
script): ORCA `orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE` (`orca`), JUP
`JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN` (`jupiter-exchange-solana`),
RAY `4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R` (`raydium`).

## Timestamps and staleness

Every token carries `capturedAt`, its window start/end, the endpoint paths used
(paths only, no credentials), notes, and exclusions; `priceAsOf` is when the
token record was read. The presets are a **snapshot, not a live feed**: the
capture time is shown wherever the data is, and once the window's last day is
no longer yesterday in UTC the app badges it dated/stale for a live
decision — still valid as a dated, reproducible example, but not current.
Numbers are never hand-edited: a maintainer with their own CoinGecko access
can capture a fresh snapshot under the same rules. Note that
`scripts/fetch_snapshot.py` is the capture script from the maintainer's Muse
environment, where CoinGecko access went through that environment's connected
credential surrogate — it is **not** a turnkey recapture path for a reader
with an ordinary API key, and it is not claimed to run as-is outside that
environment. What a reader or judge can do without it: recompute the derived
numbers from the committed snapshot and its provenance (pool days re-add to
the aggregate, shares and coverage are stated, endpoints and exclusions are
listed), and, when a server-side CoinGecko key is configured on the
deployment, use the live custom-mint route, which applies the same window,
candidate, material-pool, zero-versus-missing, and close rules.

## Limitations

- **DEX material pools only.** Volume is the disclosed material-pool set
  (e.g. ORCA 5 pools, 95.3101% of 10 candidates), not all DEX activity;
  centralized-exchange volume, OTC, and any venue CoinGecko does not track on
  Solana are absent. A treasury that would really buy on a CEX is
  looking at the wrong denominator.
- **Volume is not depth.** Historical traded volume does not say how much can
  be bought at or near a price, and this product estimates no slippage or
  price impact.
- **Reported volume may not all be economic.** Wash trading, incentive-farmed
  volume, and proprietary-AMM flow can be present in pool volume; nothing here
  detects or removes them, and pool-level rows are shown so a reader can
  deselect a pool they do not trust.
- **Pools are selected from current activity** (see coverage above), and only
  the top 10 by 24-hour volume are considered.
- **The cap is static in the arithmetic and dynamic in reality**; the buyer's
  own flow changes the denominator.
- **30 days is a short, regime-dependent sample.** Mean and median can differ
  sharply (ORCA: $731,817 vs $536,648 per day, with a $3.58M spike day), which
  is why all three bases are shown instead of one number.
- **No prediction.** Past volume, a stress haircut, and a close screen do not
  bound future volume or price, and a consistent proposal can still fail.
- Source data can contain gaps or revisions; the snapshot is what the API
  returned at the stated capture time.
