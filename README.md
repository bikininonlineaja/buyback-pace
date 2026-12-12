# Buyback Pace

## 730 days promised. 932 days needed. Something has to give.

**Can this buyback keep all of its promises at once?**

That is the question Buyback Pace answers — before the vote, while the terms can still be changed.

When a token-buyback proposal specifies a budget, a deadline, a self-imposed participation cap ("we will never be more than 2% of daily volume"), and sometimes a maximum price, each number can sound reasonable on its own. Whether they can all be true at the same time is a separate question. It is cheap to check before a vote and expensive to discover afterwards, when a treasury is already committed and voters were sold a schedule the market never supported.

Buyback Pace is a **pre-vote consistency checker and stress test** for Solana token-buyback proposals. It tests the proposal's own terms against the token's recent Solana DEX volume from the CoinGecko API, on three volume bases, and shows exactly where the terms stop fitting — and by how much.

**Live demo: https://buyback-pace.vercel.app**

No wallet. No execution. No forecast. Provenance and limitations shown with the figures.

Data by Coingecko API. The verdicts, bases, capacities, and every other derived number in this app are computed by Buyback Pace; they are our calculations, not CoinGecko fields.

## The case file: one proposal, three answers

Take a plainly **hypothetical** ORCA case — not a real ORCA proposal, and not evidence that any DAO made a mistake — of **$10,000,000 over 730 days, capped at 2% of daily volume**. The $10M is deliberately illustrative, sized near the mean-scenario capacity so the disagreement is visible. Volume here is the disclosed material-pool set (ORCA: 5 pools, 95.3101% of 10 candidates), not all DEX activity. Judged against the bundled CoinGecko snapshot (30 closed UTC days, 2026-11-12 to 2026-12-11, ORCA captured 2026-12-12T07:14:27Z), the same terms give three scenario answers:

| Volume scenario | Daily volume | 2% scenario capacity over 730 days | Days the $10M needs in that scenario | Verdict |
|---|---:|---:|---:|---|
| Mean | $731,817.46 | $10,684,534.88 | 684 | Fits |
| **Median** | **$536,648.25** | **$7,835,064.52** | **932** | **INCONSISTENT** |
| Stress (50% of median) | $268,324.13 | $3,917,532.26 | 1,864 | INCONSISTENT |

These are scenarios, not expected totals. Mean × 730 is the aggregate only if the observed 30-day distribution — spike days included — repeated; median × 730 is a run of typical days, and stress is half-typical. One day in that window printed $3,579,576.52, more than six median days combined, so the mean fit depends on above-median and spike days showing up again at a similar rate. In the median scenario, finishing on time would require about **2.55% of that daily volume**, against the 2% cap. The mean scenario allows $6.77M more than stress. The product's job is to expose that dependence before a vote, not to predict which scenario will happen.

Buyback Pace puts all three scenarios on the same page, with the 30 days behind them, so voters can see the dependence instead of inheriting a single average.

![Buyback Pace on desktop: the hypothetical ORCA proposal, 730 days promised, 932 days needed, verdict INCONSISTENT](docs/screenshots/desktop.svg)

<img src="docs/screenshots/mobile.svg" width="360" alt="Buyback Pace on mobile: the same case file, 730 days promised and 932 days needed">

## Who this is for

- **DAO treasury teams** drafting a buyback, who need to know whether their budget, deadline, and participation cap can coexist before they publish them.
- **Voters and delegates** handed a proposal sized off "average volume," who want the median and stress answers next to the flattering one.
- **Proposal authors** who would rather attach a reproducible appendix — terms, bases, pools, provenance, limitations — than ask voters to trust a screenshot of a chart.

Demand is honestly episodic and high-stakes: a treasury needs this when a buyback is being drafted or voted on, not every day. This is a new hackathon build; no users or traction are claimed.

## How it works

1. **Pick a token** — ORCA, JUP, or RAY from the committed snapshot, or enter another Solana mint for a live server-side lookup under exactly the same rules. The live route is verified in production: on 12 December 2026 a live ORCA mint lookup on the deployed app returned the same 30 closed UTC days (2026-11-12 to 2026-12-11) and the same INCONSISTENT, 932-day result at a 2% cap, and the route was checked again after the final design polish. It fails closed if the data is insufficient.
2. **Enter the proposal as written:** budget, deadline in days, participation cap, and an optional maximum price.
3. **Read the verdict first** — **CONSISTENT**, **INCONSISTENT**, or **INSUFFICIENT DATA** — with the largest budget that fits, the minimum days needed, daily capacity at the cap, and the participation the deadline would actually require.
4. **Interrogate it.** Switch between mean / median / stress, inspect the 30 closed days behind the verdict, untick a pool you do not trust and watch the whole check rerun without it, and screen a maximum price against closed-day closes. (Example: a $1.10 cap on the ORCA snapshot is above the $1.0117 snapshot price, yet only 9 of the 30 closed days closed at or below it.)
5. **Take the evidence with you.** Copy a Markdown **proposal appendix** for voters, or use the separate button to download JSON for recomputation. Both carry the terms, all three bases, the pools, full provenance, and the limitations — an exported number cannot shed its caveats.

There is no wallet, no execution, and no trading. This is the check that should happen before a vote, not a tool for placing orders.

## How Coingecko API is used

CoinGecko onchain data is the entire evidence base; without it there is no verdict. Three endpoints, all on the Solana network. In the live route, the key is sent only as the documented server-side header — never in client code, a URL, or a log:

| Endpoint | What it decides |
|---|---|
| `GET /onchain/networks/solana/tokens/{mint}` | Token identity (address, symbol, `coingecko_coin_id` asserted at capture), snapshot price, and 24-hour DEX volume for the capture-time coverage check |
| `GET /onchain/networks/solana/tokens/{mint}/pools?...&sort=h24_volume_usd_desc` | Up to 10 candidate pools per token, keeping only pools where the mint is actually the base or quote token |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/day?...&currency=usd&token={mint}&include_empty_intervals=true` | Daily USD pool volume and close for every candidate — the raw material for every basis and verdict |

Deliberate non-uses matter as much: token OHLCV is not used as a 30-day total because the docs state it covers only the most liquid pool, and coin-level market volume is not used because it mixes centralized and decentralized venues. The bundled snapshot took 36 API calls (per token: 1 token record, 1 pool listing, 10 pool OHLCV), with no retries; any HTTP error, including 429, stops a capture rather than producing a partial one. Exact endpoint paths per token, without credentials, are recorded in the snapshot's provenance and in [`docs/rules-and-endpoints.md`](docs/rules-and-endpoints.md).

## How Solana is used

Everything measured is Solana onchain activity: Solana mints, Solana DEX pools (Orca, Meteora, Raydium, ZeroFi in the bundled snapshot), and their daily traded volume, addressed by mint and pool address throughout — in the UI, the snapshot, and every export. The preset mints were cross-checked at capture against CoinGecko's own onchain token record: ORCA `orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE`, JUP `JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN`, RAY `4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R`. A custom mint is only ever described by what the API returns for that exact address — a familiar symbol proves nothing. No wallet connection or signature is needed, because the product is a pre-vote check, not an executor.

## Methodology, in brief

Full version, including recomputed figures and capture-time coverage checks: [`docs/methodology.md`](docs/methodology.md).

- **Window:** the 30 most recent **closed** UTC calendar days. The still-open current day is never included. Durations are calendar days; "2 years" means 730 days, stated explicitly.
- **Pools:** material pools are the smallest set of candidates, in descending 30-day USD volume, first reaching at least 95% of candidate volume (ORCA 5 of 10 pools, 95.3101%; JUP 7 of 10, 96.3115%; RAY 5 of 10, 97.8107%). Non-material candidates are named in provenance exclusions, not silently dropped.
- **Zero is not missing:** a returned 0 is a zero-volume day with no close; an absent candle is missing, never imputed; an aggregate day is null if any material pool is missing it, because a partial sum would silently understate volume. Missing days contribute zero only to observed-volume pool ranking and shares, and shares are subject to rounding.
- **Three scenarios, always:** mean (the aggregate only if the observed distribution repeated), median (a typical-day run, not an expected total), and stress = **50% of the median**. None is a forecast or a confidence interval; together they show dependence on spike days.
- **Arithmetic:** daily capacity = basis volume × cap; maximum consistent budget = daily capacity × duration; minimum days = `ceil(budget / daily capacity)`; required participation = budget ÷ (duration × basis volume). Snapshot values are rounded once at capture (see the full methodology); app arithmetic then runs at full precision on those stored values, with rounding at display, a relative tolerance of 1e-9, and a half-cent allowance for a budget typed as the maximum displayed to cents.
- **Maximum price is a screen, not a forecast:** it reports how many closed days closed at or below the cap and never upgrades a verdict. Its one hard use: if the captured price was already above the proposal's own cap, the terms did not permit starting at that captured price, and the verdict says so.
- **Fail closed:** fewer than 20 valid volume days, a non-positive basis, or invalid inputs produce "insufficient data" with no derived capacity — never a guess.

## Limitations

These are part of the product, not fine print. Read them before quoting any number from this app.

- **DEX material pools only.** Volume is the disclosed material-pool set, not all DEX activity; centralized-exchange volume, OTC, and any venue CoinGecko does not track on Solana are absent. A treasury that would really buy on a CEX is looking at the wrong denominator.
- **Volume is not depth.** Historical traded volume does not say how much can be bought at or near a price. This product makes **no slippage, price-impact, or executable-price claim**, anywhere.
- **No prediction, no guarantee.** Past volume, a stress haircut, and a close screen do not bound future volume or price. "Consistent" means only that the proposal's own numbers do not contradict the stated historical basis; a consistent proposal can still fail.
- **Reported volume may not all be economic.** Wash trading, incentive-farmed volume, and proprietary-AMM flow can be present; nothing here detects or removes them. Pool-level rows are shown so a reader can deselect a pool they do not trust.
- **Pools are selected from current activity** (top 10 by 24-hour volume at capture), so a pool that traded heavily earlier in the window but was quiet at capture can be absent.
- **The cap is static in the arithmetic and dynamic in reality** — the buyer's own flow changes the denominator, and none of that is modelled.
- **30 days is a short, regime-dependent sample**, which is exactly why all three bases are shown instead of one number.
- **The presets are a dated snapshot, not a live feed** (snapshot file 2026-12-12T07:14:27Z; tokens captured 07:14:27Z–07:14:39Z, each shown with its verdict). Once the window's last day is no longer yesterday in UTC, the app badges it as dated/stale for a live decision — still valid as a reproducible example. The live custom-mint route is the current-data path: it is verified in production (see above), needs a server-side `COINGECKO_API_KEY`, and without one returns a tidy "unavailable" response while the snapshot tokens keep working.
- Fees, treasury operations, taxes, and market-maker arrangements are out of scope. This is not financial advice.

## Roadmap

Only after the above is understood: a turnkey snapshot recapture for an ordinary CoinGecko key (see the honest note under Setup), more preset tokens, shareable links that encode a proposal's terms, and a clearly separated, opt-in CEX denominator for treasuries that genuinely execute there — never blended silently into the DEX number.

## Setup

```bash
npm install
npm run dev
```

That is all. The committed snapshot (ORCA / JUP / RAY) needs **no API key** (after dependencies are installed, the snapshot itself needs no API call), so the demo a judge sees is the demo in this README.

Optional — live custom mints: copy `.env.example` to `.env.local` and set `COINGECKO_API_KEY` to your own CoinGecko key. It is **server-only**: never prefix it with `NEXT_PUBLIC_`, never commit it. On Vercel, set it in Project Settings → Environment Variables and redeploy. Without it, the custom-mint route returns a clean unavailable response and everything else works.

An honest note on `scripts/fetch_snapshot.py`: it is the maintainer's actual capture script, included so the snapshot's rules can be read in code, from their Muse environment, where CoinGecko access went through that environment's connected credential surrogate. It contains no key, and it is **not** a turnkey recapture path for a reader with an ordinary API key, nor claimed to run as-is outside that environment — please do not try to run it as part of judging. What you can verify without it: every derived number, from [`data/snapshot.json`](data/snapshot.json) and its provenance (pool days re-add to the aggregate exactly; shares, coverage, endpoints, and exclusions are all stated), the live custom-mint route on the deployed app, plus the test suite below.

## Tests

```bash
npm test          # 72 tests, Vitest
npm run typecheck
npm run lint
npm run build
```

The suite covers the calculation engine (bases, fail-closed rules, zero-versus-missing, price screen, pool deselection), the CoinGecko server mapping, and formatting/exports — including that exported appendices keep their limitations and provenance.

## Project structure

```
app/                  Next.js app; app/api/token/route.ts is the server-only live mint route
components/           BuybackPace.tsx (UI), VolumeChart.tsx, format-ui.ts
lib/                  calc.ts (pure engine, methodology in its header), coingecko-server.ts,
                      export.ts (appendix + provenance), format.ts, types.ts
data/snapshot.json    Committed CoinGecko snapshot, 2026-11-12..2026-12-11 UTC, with provenance
docs/                 methodology.md, rules-and-endpoints.md, screenshots
tests/                Vitest suite and fixtures
scripts/              Maintainer capture script (see the honest note under Setup)
```

Built from scratch during the hackathon window (December 2026), for one track: the data rules and methodology, the snapshot capture, the calculation engine, the editorial front page and dark Case File UI, the appendix/provenance exports, the server-side custom-mint route, and the tests. Next.js 15, React 19, TypeScript, Vitest; no chart or UI library.

Data by Coingecko API. Verdicts and all derived numbers are Buyback Pace's own calculations, not CoinGecko fields.
