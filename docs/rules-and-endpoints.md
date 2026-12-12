# Rules and endpoints

Checked 2026-12-12 against the official pages below. This is a working
summary for this project, not a substitute for the listing.

## Official sources

- Hackathon page: https://superteam.fun/earn/hackathon/long-tail
- Trading & Financial Markets listing (the track entered):
  https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data/
- Long Tail Builder Kit: https://faint-thicket-5vqq.here.now/index.html
  and its agent-readable version https://faint-thicket-5vqq.here.now/KIT.md
- CoinGecko API docs: https://docs.coingecko.com/

## What the rules require

- Build window 1–15 Dec 2026; submissions close **15 Dec 2026, 23:59 UTC**
  (16 Dec 2026, 06:59 WIB). Results 22 Dec.
- Trading track: tools that help traders, LPs, and treasuries find, size,
  execute, and manage positions on Solana. "The numbers must be right and the
  risk visible. You don't need to show profits." Judging: usefulness,
  CoinGecko data at work, execution (works end to end, runnable from the
  README), Solana integration, design and a clear 3-minute demo; this track's
  lens is whether the numbers are right and the risk is handled.
- Built during the hackathon; an existing project may enter only with a new,
  clearly separate feature built from 1 Dec, described in the README.
- One project, one track. A team may enter several tracks with different
  projects and win once per track.
- CoinGecko API data must be a core part of the product; other APIs and
  infrastructure are welcome.
- The project must use Solana: Solana onchain data, or a wallet connection,
  signature, payment, or program. Mainnet or devnet; paper trading is fine.
- Never commit API keys. Leaked keys or fabricated results take an entry out
  of the running. The complimentary Analyst key is for your own hackathon
  project only — no sharing, selling, publishing, reselling data, multiple
  keys, or working around rate limits — and access ends 31 Dec 2026.
- Not considered: slides/mock-ups/concept video without a working build,
  projects that mention CoinGecko without meaningfully using the API, a
  template or Builder Kit recipe with a new skin, leaked keys, fabricated
  results, or one project in several tracks.
- Builder Kit additions: call the API from a server or proxy, never with the
  key in client code; show "Data by Coingecko API" wherever the data appears,
  following the attribution guide; any scores, labels, or decisions you
  compute are yours, not CoinGecko fields, and the UI should say so.

## Deliverables

- A link to the live app or demo (the repo if there is no UI).
- A public GitHub repo.
- A demo video of up to 3 minutes (YouTube, Loom, or X), viewable by anyone
  with the link.
- A README with setup steps and an `.env.example` (no real keys), a short
  "How Coingecko API is used" section, a "How Solana is used" section, two to
  four screenshots or GIFs, and, for an existing project, what was built from
  1 Dec onwards.
- CoinGecko API data attributed wherever it is shown.
- Anything else, such as docs or a deck, goes in the repo.

## CoinGecko endpoints used

Base `https://pro-api.coingecko.com/api/v3`, key sent only as the
`x-cg-pro-api-key` header, Solana network ID `solana`. Exact paths used for
each token, without credentials, are recorded in the snapshot's provenance.

| Endpoint | Used for | Docs |
|---|---|---|
| `GET /onchain/networks/solana/tokens/{mint}` | Token identity (address, symbol, `coingecko_coin_id`), snapshot `price_usd`, 24-hour DEX `volume_usd` for the capture-time coverage check | https://docs.coingecko.com/reference/token-data-contract-address |
| `GET /onchain/networks/solana/tokens/{mint}/pools?include=base_token,quote_token,dex&page=1&sort=h24_volume_usd_desc` | Candidate pools. Docs: up to 20 pools per page; default ranking mixes liquidity and 24-hour volume, so the explicit `h24_volume_usd_desc` sort is requested; `include` returns related tokens and DEX under `included` | https://docs.coingecko.com/reference/top-pools-contract-address.md |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/day?aggregate=1&limit=35&currency=usd&token={mint}&include_empty_intervals=true` | Daily pool volume and close. Docs: rows are `[timestamp, open, high, low, close, volume]` in epoch seconds; `currency=usd` returns OHLCV in USD; `token` accepts `base`, `quote`, or a token address and selects which token the chart is for; intervals with no swaps are skipped by default and `include_empty_intervals=true` fills gaps with volume 0 and OHLC = previous close; each call covers at most 6 months | https://docs.coingecko.com/reference/pool-ohlcv-contract-address.md |

Deliberately not used as a 30-day total: token OHLCV
(https://docs.coingecko.com/reference/token-ohlcv-token-address), because the
docs state it returns data from the token's most liquid pool only; and
coin-level market volume, because it mixes centralized and decentralized
venues. See the reconciliation section of
[`methodology.md`](methodology.md).

The bundled snapshot took 36 API calls (per token: 1 token record, 1 pool
listing, 10 pool OHLCV), with redirects refused and no retries; any HTTP
error, including 429, stops the capture.
