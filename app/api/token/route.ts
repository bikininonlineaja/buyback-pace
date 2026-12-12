/**
 * GET /api/token?mint=<solana mint>
 *
 * Success: { token: TokenSnapshot, live: true, capturedAt: string }
 * Errors are clean JSON { error, message, details? }:
 *   400 invalid_mint · 503 not_configured (no server key) ·
 *   404 not_found · 422 insufficient_data · 429 rate_limited ·
 *   502/504 upstream problems.
 *
 * The CoinGecko key lives only in the server environment
 * (COINGECKO_API_KEY). It is never sent to the browser, put in a URL,
 * or logged. Responses are cached in memory for 10 minutes per mint
 * (see lib/coingecko-server.ts).
 */

import { NextResponse } from "next/server";
import {
  CoinGeckoError,
  getTokenSnapshot,
  isValidSolanaMint,
} from "@/lib/coingecko-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Server lookup deadline is 25s (lib/coingecko-server.ts); allow it to finish.
export const maxDuration = 30;

function errorResponse(
  status: number,
  error: string,
  message: string,
  details?: Record<string, unknown>,
) {
  return NextResponse.json(
    { error, message, ...(details ? { details } : {}) },
    { status, headers: { "cache-control": "no-store" } },
  );
}

export async function GET(request: Request) {
  const mint = new URL(request.url).searchParams.get("mint")?.trim() ?? "";
  if (!isValidSolanaMint(mint)) {
    return errorResponse(
      400,
      "invalid_mint",
      "Provide ?mint= as a Solana base58 address (32-44 characters).",
    );
  }

  const apiKey = process.env.COINGECKO_API_KEY;
  if (!apiKey) {
    return errorResponse(
      503,
      "not_configured",
      "Live lookup is not configured on this deployment (no server-side CoinGecko key). The committed snapshot still works.",
    );
  }

  try {
    const { token, capturedAt } = await getTokenSnapshot(mint, apiKey);
    return NextResponse.json(
      { token, live: true, capturedAt },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    if (err instanceof CoinGeckoError) {
      return errorResponse(err.status, err.code, err.message, err.details);
    }
    // No err detail echoed: it could carry upstream internals.
    return errorResponse(502, "upstream_error", "Live lookup failed unexpectedly.");
  }
}
