import { describe, expect, it } from "vitest";
import { assessProposal } from "@/lib/calc";
import { proposalMarkdown, provenanceJson } from "@/lib/export";
import {
  formatDate,
  formatDateTimeUtc,
  formatDays,
  formatPct,
  formatUsd,
  formatUsdFull,
} from "@/lib/format";
import type { ProposalInput } from "@/lib/types";
import { flat, makeToken } from "./fixtures/builders";

describe("format", () => {
  it("compact USD for millions up, full below", () => {
    expect(formatUsd(11_080_000)).toBe("$11.08M");
    expect(formatUsd(1_230_000_000)).toBe("$1.23B");
    expect(formatUsd(999_999)).toBe("$999,999");
    expect(formatUsd(1_234)).toBe("$1,234");
    expect(formatUsd(-2_500_000)).toBe("-$2.50M");
  });
  it("sub-dollar prices keep significant digits", () => {
    expect(formatUsd(0.5)).toBe("$0.5");
    expect(formatUsd(0.1234)).toBe("$0.1234");
    expect(formatUsd(0.00001234)).toBe("$0.00001234");
    expect(formatUsd(0)).toBe("$0.00");
  });
  it("missing values are a dash, never $0", () => {
    for (const v of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(formatUsd(v)).toBe("—");
      expect(formatUsdFull(v)).toBe("—");
      expect(formatPct(v)).toBe("—");
      expect(formatDays(v)).toBe("—");
    }
  });
  it("full USD, percent, days, dates are deterministic en-US/UTC", () => {
    expect(formatUsdFull(1_234_567.891)).toBe("$1,234,567.89");
    expect(formatPct(10)).toBe("10.00%");
    expect(formatPct(33.333, 1)).toBe("33.3%");
    expect(formatDays(1)).toBe("1 day");
    expect(formatDays(30)).toBe("30 days");
    expect(formatDays(90)).toBe("90 days (~3.0 months)");
    expect(formatDays(730)).toBe("730 days (~2.0 years)");
    expect(formatDate("2026-12-01")).toBe("Dec 1, 2026");
    expect(formatDateTimeUtc("2026-12-12T07:13:09.000Z")).toBe("Dec 12, 2026, 07:13 UTC");
    expect(formatDate("not-a-date")).toBe("not-a-date");
  });
});

describe("exports", () => {
  const token = makeToken(flat(1_000_000), { closes: flat(1.5) });
  const input: ProposalInput = {
    budgetUsd: 6_000_000,
    durationDays: 30,
    participationCapPct: 10,
    basis: "stress",
    maxPriceUsd: 3,
  };
  const assessment = assessProposal(token, input);
  const opts = {
    capturedAt: "2026-12-12T00:00:00.000Z",
    source: "CoinGecko onchain API",
    snapshotOrLive: "committed snapshot",
  };

  it("markdown carries verdict, numbers, sensitivity and price screen", () => {
    const md = proposalMarkdown(token, input, assessment, opts);
    expect(md).toContain("INCONSISTENT");
    expect(md).toContain("$6,000,000.00");
    expect(md).toContain("stress (50% of median)");
    expect(md).toContain("| mean |");
    expect(md).toContain("Maximum-price screen");
    expect(md).toContain(token.mint);
  });
  it("markdown cannot shed limitations, attribution or disclaimer", () => {
    const md = proposalMarkdown(token, input, assessment, opts);
    expect(md).toMatch(/DEX material pools only/);
    expect(md).toMatch(/not liquidity depth/);
    expect(md).toMatch(/no slippage/i);
    expect(md).toMatch(/not a guarantee/);
    expect(md).toContain("Data by CoinGecko API");
    expect(md).toMatch(/derived numbers are Buyback Pace calculations/);
    expect(md).toContain("Sensitivity (volume only)");
    expect(md).toMatch(/typical-day scenario, not an expected total|typical-day scenario/);
    expect(md).toContain("Original material-set coverage");
    expect(md).toMatch(/committed snapshot/);
    expect(md).toContain("GET /onchain/networks/solana/tokens/{mint}/pools");
  });
  it("JSON is parseable, full precision, and carries the same caveats", () => {
    const parsed = JSON.parse(provenanceJson(token, input, assessment, opts));
    expect(parsed.assessment.verdict).toBe("inconsistent");
    expect(parsed.assessment.maxConsistentBudgetUsd).toBe(1_500_000);
    expect(parsed.input).toEqual(input);
    expect(parsed.limitations.join(" ")).toMatch(/DEX material pools only/);
    expect(parsed.attribution).toMatch(/Data by CoinGecko API.*Buyback Pace calculations/);
    expect(parsed.disclaimer).toMatch(/not a guarantee of execution/i);
    expect(parsed.token.pools).toHaveLength(1);
    expect(parsed.methodology.join(" ")).toMatch(/50% of the median/);
  });
  it("insufficient-data exports say so instead of printing capacities", () => {
    const thin = makeToken([...flat(1_000_000, 5), ...Array(25).fill(null)]);
    const md = proposalMarkdown(thin, input, assessProposal(thin, input), opts);
    expect(md).toContain("INSUFFICIENT DATA");
    expect(md).toContain("| Daily capacity at cap | — |");
  });
});
