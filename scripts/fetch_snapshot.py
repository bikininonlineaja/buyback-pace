#!/usr/bin/env python3
"""Capture the Buyback Pace DEX snapshot from the CoinGecko Pro API.

VM-only repeatable capture: the credential comes from Muse's registered
`custom.coingecko` connection as a dynamic surrogate. No key is read from,
written to, or passed through this file, the environment, arguments, or logs.
Redirects are refused and any HTTP error (including 429) stops the run with
no retry.

Method (see docs/methodology.md):
- Window: the 30 most recent *closed* UTC calendar days. The current,
  still-open UTC day is never included.
- Candidates: up to 10 Solana pools per token, ranked by the API's
  h24_volume_usd_desc sort at capture time.
- Material pools: candidates in descending 30-day USD volume until their
  cumulative share first reaches >= 95% of candidate 30-day volume.
- Daily pool OHLCV in USD, oriented to the token mint (`token=<mint>`),
  with include_empty_intervals=true: a returned 0 is the source's
  documented no-swap interval, an absent candle is missing (null).
- The aggregate day is null if any material pool is missing that day.

Usage: python3 scripts/fetch_snapshot.py [--out data/snapshot.json]
"""
import argparse
import datetime as dt
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_json_response  # noqa: E402

BASE = "https://pro-api.coingecko.com/api/v3"
HOST = "pro-api.coingecko.com"
CANDIDATE_LIMIT = 10
MATERIAL_SHARE_PCT = 95.0
CLOSED_DAYS = 30

# Mints cross-checked against CoinGecko's own onchain token record
# (symbol + coingecko_coin_id are asserted at capture) and public listings.
TOKENS = [
    {"symbol": "ORCA", "mint": "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE"},
    {"symbol": "JUP", "mint": "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"},
    {"symbol": "RAY", "mint": "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R"},
]

calls = 0


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused, verify the endpoint")


def get(path: str) -> dict:
    """One authenticated GET. Stops the whole run on any HTTP error."""
    global calls
    calls += 1
    request = urllib.request.Request(BASE + path, headers={"Accept": "application/json"})
    add_surrogate_to_request(request, "custom.coingecko", allowed_hosts=[HOST])
    try:
        with urllib.request.build_opener(NoRedirect()).open(request, timeout=30) as resp:
            return read_json_response(resp)
    except urllib.error.HTTPError as e:
        raise SystemExit(f"CoinGecko HTTP {e.code} for {path}; stopping, no retry") from None


def now_utc() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def iso(t: dt.datetime) -> str:
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def fnum(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def capture_token(spec: dict, dates: list[str]) -> dict:
    mint = spec["mint"]
    endpoints = []

    token_path = f"/onchain/networks/solana/tokens/{mint}"
    endpoints.append(token_path)
    token_at = now_utc()
    attrs = get(token_path)["data"]["attributes"]
    if attrs.get("address") != mint or attrs.get("symbol") != spec["symbol"]:
        raise SystemExit(f"token identity mismatch for {spec['symbol']}: {attrs.get('symbol')} {attrs.get('address')}")
    coin_id = attrs.get("coingecko_coin_id")
    if not coin_id:
        raise SystemExit(f"no coingecko_coin_id for {spec['symbol']}; refusing unverified mint")
    price_usd = fnum(attrs.get("price_usd"))
    token_h24 = fnum((attrs.get("volume_usd") or {}).get("h24"))

    pools_path = (
        f"/onchain/networks/solana/tokens/{mint}/pools"
        "?include=base_token,quote_token,dex&page=1&sort=h24_volume_usd_desc"
    )
    endpoints.append(pools_path)
    listing = get(pools_path)
    dex_names = {
        i["id"]: (i.get("attributes") or {}).get("name") or i["id"]
        for i in listing.get("included", []) if i.get("type") == "dex"
    }
    candidates = []
    seen = set()
    for pool in listing.get("data", []):
        a = pool["attributes"]
        rel = pool.get("relationships", {})
        sides = {
            ((rel.get(k) or {}).get("data") or {}).get("id", "").removeprefix("solana_")
            for k in ("base_token", "quote_token")
        }
        if mint not in sides or a["address"] in seen:
            continue
        seen.add(a["address"])
        dex_id = ((rel.get("dex") or {}).get("data") or {}).get("id", "unknown")
        candidates.append({
            "address": a["address"],
            "dex": dex_names.get(dex_id, dex_id),
            "name": a.get("name") or a["address"],
            "h24": fnum((a.get("volume_usd") or {}).get("h24")) or 0.0,
            "created": a.get("pool_created_at"),
        })
        if len(candidates) >= CANDIDATE_LIMIT:
            break
    if not candidates:
        raise SystemExit(f"no candidate pools for {spec['symbol']}")

    for c in candidates:
        path = (
            f"/onchain/networks/solana/pools/{c['address']}/ohlcv/day"
            f"?aggregate=1&limit=35&currency=usd&token={mint}&include_empty_intervals=true"
        )
        endpoints.append(path)
        resp = get(path)
        meta = resp.get("meta") or {}
        meta_sides = {(meta.get(k) or {}).get("address") for k in ("base", "quote")}
        c["oriented"] = mint in meta_sides
        candles = {}
        latest_close = None
        for row in resp["data"]["attributes"]["ohlcv_list"]:
            day = dt.datetime.fromtimestamp(row[0], dt.timezone.utc)
            if (day.hour, day.minute, day.second) != (0, 0, 0):
                continue  # daily candles must open at 00:00 UTC
            candles[day.date().isoformat()] = (fnum(row[4]), fnum(row[5]))
        if candles:
            latest_close = candles[max(candles)][0]
        c["latest_close"] = latest_close
        daily, missing = [], []
        for date in dates:
            if date not in candles or candles[date][1] is None:
                daily.append({"date": date, "volumeUsd": None, "closeUsd": None})
                missing.append(date)
                continue
            close, volume = candles[date]
            volume = round(volume, 2)
            # A zero-volume empty interval carries the previous close in the
            # source; that is not a traded close, so no close is recorded.
            daily.append({
                "date": date,
                "volumeUsd": volume,
                "closeUsd": round(close, 8) if (c["oriented"] and volume > 0 and close) else None,
            })
        c["daily"] = daily
        c["missingDays"] = missing
        c["volume30dUsd"] = round(sum(d["volumeUsd"] or 0.0 for d in daily), 2)

    candidate_total = round(sum(c["volume30dUsd"] for c in candidates), 2)
    if candidate_total <= 0:
        raise SystemExit(f"candidate 30-day volume is zero for {spec['symbol']}")
    ranked = sorted(candidates, key=lambda c: c["volume30dUsd"], reverse=True)
    material, cumulative = [], 0.0
    for c in ranked:
        if cumulative / candidate_total * 100 >= MATERIAL_SHARE_PCT:
            break
        material.append(c)
        cumulative += c["volume30dUsd"]
    material_share = round(cumulative / candidate_total * 100, 4)

    # Aggregate close screen: the largest material pool, only when its most
    # recent candle is within 25% of the token price (orientation sanity).
    primary = material[0]
    close_ok = bool(
        primary["oriented"] and price_usd and primary["latest_close"]
        and abs(primary["latest_close"] / price_usd - 1) <= 0.25
    )
    daily, missing_days = [], []
    for i, date in enumerate(dates):
        values = [p["daily"][i]["volumeUsd"] for p in material]
        if any(v is None for v in values):
            daily.append({"date": date, "volumeUsd": None, "closeUsd": None})
            missing_days.append(date)
        else:
            daily.append({
                "date": date,
                "volumeUsd": round(sum(values), 2),
                "closeUsd": primary["daily"][i]["closeUsd"] if close_ok else None,
            })

    candidate_h24 = sum(c["h24"] for c in candidates)
    notes = [
        f"CoinGecko onchain token record: symbol {attrs['symbol']}, coingecko_coin_id {coin_id}, mint {mint}.",
        "Candidates are the top pools by h24_volume_usd_desc at capture time (max 10); "
        "material pools are the smallest descending-30-day-volume set reaching >=95% of candidate 30-day volume.",
        "sharePct is a pool's share of candidate (considered) 30-day volume, so material shares sum to materialSharePct.",
        "OHLCV requested in USD and oriented with token=<mint>; include_empty_intervals=true, so a returned 0 is the "
        "source's documented no-swap interval and an absent candle is missing (null), never imputed.",
        (f"Close screen from the largest material pool {primary['address']} ({primary['name']}, {primary['dex']}); "
         "its latest candle was within 25% of the token price at capture. Zero-volume days have no close.")
        if close_ok else
        "No reliable aggregate close: the largest material pool failed the orientation/price sanity check, so closeUsd is null.",
    ]
    if token_h24:
        notes.append(
            f"Capture-time coverage check (not a 30-day reconciliation): candidate pools' h24 volume "
            f"${candidate_h24:,.2f} vs the token record's h24 DEX volume ${token_h24:,.2f} "
            f"({candidate_h24 / token_h24 * 100:.2f}%), read seconds apart."
        )
    exclusions = [
        "Pools beyond the top 10 by 24h USD volume at capture time were not fetched; a pool that was active "
        "earlier in the window but quiet at capture can therefore be absent.",
        "The current open UTC day is excluded; centralized-exchange volume is excluded (DEX-only).",
    ] + [
        f"Non-material candidate {c['address']} ({c['name']}, {c['dex']}): "
        f"${c['volume30dUsd']:,.2f} 30-day volume, {c['volume30dUsd'] / candidate_total * 100:.4f}% of candidates."
        for c in ranked if c not in material
    ]

    return {
        "symbol": spec["symbol"],
        "name": attrs.get("name") or spec["symbol"],
        "mint": mint,
        "priceUsd": price_usd,
        "priceAsOf": iso(token_at) if price_usd is not None else None,
        "pools": [{
            "address": p["address"],
            "dex": p["dex"],
            "name": p["name"],
            "daily": p["daily"],
            "volume30dUsd": p["volume30dUsd"],
            "sharePct": round(p["volume30dUsd"] / candidate_total * 100, 4),
            "missingDays": p["missingDays"],
        } for p in material],
        "daily": daily,
        "coverage": {
            "closedDays": len(dates),
            "daysWithVolume": sum(1 for d in daily if d["volumeUsd"] is not None),
            "missingDays": missing_days,
            "materialPoolCount": len(material),
            "poolsConsidered": len(candidates),
            "materialSharePct": material_share,
        },
        "reconciliation": {
            "tokenVolume30dUsd": None,
            "poolVolume30dUsd": round(cumulative, 2),
            "differencePct": None,
            "note": (
                "No comparable CoinGecko 30-day DEX token total was used: the onchain token record exposes "
                "h24 volume only, token OHLCV covers only the most liquid pool, and coin-level market volume "
                "mixes centralized and decentralized venues. The capture-time h24 coverage check is in provenance notes."
            ),
        },
        "provenance": {
            "endpoints": endpoints,
            "capturedAt": iso(token_at),
            "windowStart": dates[0],
            "windowEnd": dates[-1],
            "notes": notes,
            "exclusions": exclusions,
        },
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(Path(__file__).resolve().parent.parent / "data" / "snapshot.json"))
    args = ap.parse_args()

    today = now_utc().date()
    end = today - dt.timedelta(days=1)  # last closed UTC day
    dates = [(end - dt.timedelta(days=CLOSED_DAYS - 1 - i)).isoformat() for i in range(CLOSED_DAYS)]
    captured = now_utc()
    tokens = [capture_token(spec, dates) for spec in TOKENS]
    snapshot = {
        "schemaVersion": 1,
        "capturedAt": iso(captured),
        "window": {"startDate": dates[0], "endDate": dates[-1], "closedDays": CLOSED_DAYS, "timezone": "UTC"},
        "source": "CoinGecko Pro API onchain (Solana DEX pools and daily pool OHLCV)",
        "tokens": tokens,
    }
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(snapshot, indent=2, allow_nan=False) + "\n")
    print(f"wrote {out} window {dates[0]}..{dates[-1]} api_calls={calls}")
    for t in tokens:
        c = t["coverage"]
        print(t["symbol"], "price", t["priceUsd"], "material", c["materialPoolCount"], "/", c["poolsConsidered"],
              "share", c["materialSharePct"], "missing", c["missingDays"],
              "pool30d", t["reconciliation"]["poolVolume30dUsd"])


if __name__ == "__main__":
    main()
