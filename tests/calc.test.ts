import { describe, expect, it } from "vitest";
import {
  aggregatePools,
  assessProposal,
  dailyVolumeBasis,
  budgetFitsCapacity,
  mean,
  median,
  parseProposalNumber,
  windowIsStale,
} from "@/lib/calc";
import type { ProposalInput } from "@/lib/types";
import { DATES, dailyFrom, flat, makeToken, poolFrom } from "./fixtures/builders";

const input = (over: Partial<ProposalInput> = {}): ProposalInput => ({
  budgetUsd: 1_000_000,
  durationDays: 30,
  participationCapPct: 10,
  basis: "median",
  ...over,
});

describe("mean / median", () => {
  it("computes mean and odd/even medians", () => {
    expect(mean([1, 2, 6])).toBe(3);
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
  it("returns NaN for empty input and does not mutate", () => {
    expect(mean([])).toBeNaN();
    expect(median([])).toBeNaN();
    const values = [3, 1, 2];
    median(values);
    expect(values).toEqual([3, 1, 2]);
  });
});

describe("dailyVolumeBasis", () => {
  it("stress is 50% of the median, not 50% of the spike-inflated mean", () => {
    const daily = dailyFrom([...flat(100, 29), 10_000]);
    expect(dailyVolumeBasis(daily, "mean")).toBeCloseTo(430);
    expect(dailyVolumeBasis(daily, "median")).toBe(100);
    expect(dailyVolumeBasis(daily, "stress")).toBe(50);
  });
  it("ignores null, negative, NaN and infinite volumes; null when none valid", () => {
    const daily = dailyFrom([100, null, -5, Number.NaN, Number.POSITIVE_INFINITY, 300]);
    expect(dailyVolumeBasis(daily, "mean")).toBe(200);
    expect(dailyVolumeBasis(dailyFrom(flat(0, 0)), "mean")).toBeNull();
  });
  it("keeps genuine zero-volume days valid", () => {
    expect(dailyVolumeBasis(dailyFrom([0, 100]), "mean")).toBe(50);
  });
});

describe("assessProposal arithmetic", () => {
  it("exact-fit budget is consistent with exact derived values", () => {
    const a = assessProposal(makeToken(), input({ budgetUsd: 3_000_000 }));
    expect(a.verdict).toBe("consistent");
    expect(a.dailyCapacityUsd).toBe(100_000);
    expect(a.maxConsistentBudgetUsd).toBe(3_000_000);
    expect(a.minimumDaysNeeded).toBe(30);
    expect(a.requiredParticipationPct).toBeCloseTo(10);
    expect(a.daysUsed).toBe(30);
  });
  it("allows relative epsilon 1e-9 but not a real overage", () => {
    expect(
      assessProposal(makeToken(), input({ budgetUsd: 3_000_000 * (1 + 5e-10) })).verdict,
    ).toBe("consistent");
    expect(
      assessProposal(makeToken(), input({ budgetUsd: 3_000_000 * 1.000001 })).verdict,
    ).toBe("inconsistent");
  });
  it("minimum days rounds up", () => {
    expect(assessProposal(makeToken(), input({ budgetUsd: 200_000 })).minimumDaysNeeded).toBe(2);
    expect(assessProposal(makeToken(), input({ budgetUsd: 200_001 })).minimumDaysNeeded).toBe(3);
  });
  it("required participation exposes an unrealistic deadline", () => {
    const a = assessProposal(makeToken(), input({ budgetUsd: 6_000_000 }));
    expect(a.verdict).toBe("inconsistent");
    expect(a.requiredParticipationPct).toBeCloseTo(20);
    expect(a.minimumDaysNeeded).toBe(60);
    expect(a.reasons.join(" ")).toMatch(/at least 60/);
  });
  it("duration of 1 day and cap of 100% are valid edges", () => {
    const a = assessProposal(
      makeToken(),
      input({ budgetUsd: 1_000_000, durationDays: 1, participationCapPct: 100 }),
    );
    expect(a.verdict).toBe("consistent");
    expect(a.maxConsistentBudgetUsd).toBe(1_000_000);
  });
  it("stress basis can flip a median-consistent proposal", () => {
    const token = makeToken();
    expect(assessProposal(token, input({ budgetUsd: 2_000_000 })).verdict).toBe("consistent");
    const stressed = assessProposal(token, input({ budgetUsd: 2_000_000, basis: "stress" }));
    expect(stressed.verdict).toBe("inconsistent");
    expect(stressed.maxConsistentBudgetUsd).toBe(1_500_000);
  });
  it("sensitivity covers all three bases in order, full precision", () => {
    const token = makeToken([...flat(100_000, 29), 10_000_000]);
    const a = assessProposal(token, input({ budgetUsd: 300_000 }));
    expect(a.sensitivity.map((s) => s.basis)).toEqual(["mean", "median", "stress"]);
    expect(a.sensitivity[1].dailyVolumeUsd).toBe(100_000);
    expect(a.sensitivity[2].dailyVolumeUsd).toBe(50_000);
    expect(a.sensitivity[2].minimumDaysNeeded).toBe(60);
    expect(a.meanDailyVolumeUsd).toBeCloseTo(12_900_000 / 30, 6);
  });
  it("never claims a guarantee in its reasons", () => {
    const a = assessProposal(makeToken(), input());
    expect(a.reasons.join(" ")).toMatch(/not a guarantee/);
  });
});

describe("fail closed", () => {
  it("19 valid days is insufficient, 20 is enough", () => {
    const nineteen = makeToken([...flat(1_000_000, 19), ...Array(11).fill(null)]);
    const a = assessProposal(nineteen, input());
    expect(a.verdict).toBe("insufficient-data");
    expect(a.dailyCapacityUsd).toBeNull();
    expect(a.maxConsistentBudgetUsd).toBeNull();
    expect(a.sensitivity.every((s) => s.maxBudgetUsd === null)).toBe(true);
    const twenty = makeToken([...flat(1_000_000, 20), ...Array(10).fill(null)]);
    expect(assessProposal(twenty, input()).verdict).toBe("consistent");
  });
  it("missing days are excluded and named, not treated as zero", () => {
    const token = makeToken([...flat(1_000_000, 25), ...Array(5).fill(null)]);
    const a = assessProposal(token, input({ basis: "mean" }));
    expect(a.meanDailyVolumeUsd).toBe(1_000_000);
    expect(a.missingDays).toEqual(DATES.slice(25));
    expect(a.reasons.join(" ")).toMatch(/not treated as zero/);
  });
  it("all-zero volume gives no capacity", () => {
    const a = assessProposal(makeToken(flat(0)), input());
    expect(a.verdict).toBe("insufficient-data");
    expect(a.daysUsed).toBe(30);
    expect(a.dailyCapacityUsd).toBeNull();
  });
  it.each([
    ["budget 0", { budgetUsd: 0 }],
    ["negative budget", { budgetUsd: -1 }],
    ["NaN budget", { budgetUsd: Number.NaN }],
    ["infinite budget", { budgetUsd: Number.POSITIVE_INFINITY }],
    ["duration 0", { durationDays: 0 }],
    ["duration under 1", { durationDays: 0.5 }],
    ["NaN duration", { durationDays: Number.NaN }],
    ["cap 0", { participationCapPct: 0 }],
    ["cap over 100", { participationCapPct: 100.1 }],
    ["NaN cap", { participationCapPct: Number.NaN }],
    ["negative max price", { maxPriceUsd: -2 }],
  ])("invalid input (%s) is insufficient-data with a reason", (_label, over) => {
    const a = assessProposal(makeToken(), input(over));
    expect(a.verdict).toBe("insufficient-data");
    expect(a.reasons.length).toBeGreaterThan(0);
    expect(a.dailyCapacityUsd).toBeNull();
  });
});

describe("pools", () => {
  const poolA = poolFrom("PoolAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", flat(600_000), flat(2));
  const poolB = poolFrom("PoolBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB", flat(400_000), flat(4));
  const token = makeToken(flat(1_000_000), { pools: [poolA, poolB] });

  it("excluding a pool recomputes the daily series and capacity", () => {
    const a = assessProposal(token, input({ budgetUsd: 2_000_000 }), [poolA.address]);
    expect(a.medianDailyVolumeUsd).toBe(600_000);
    expect(a.maxConsistentBudgetUsd).toBe(1_800_000);
    expect(a.verdict).toBe("inconsistent");
    expect(a.dailyUsed[0].closeUsd).toBe(2);
  });
  it("full set or no selection uses token.daily", () => {
    expect(assessProposal(token, input()).medianDailyVolumeUsd).toBe(1_000_000);
    expect(
      assessProposal(token, input(), [poolB.address, poolA.address]).medianDailyVolumeUsd,
    ).toBe(1_000_000);
  });
  it("empty selection and unknown addresses fail visibly", () => {
    expect(assessProposal(token, input(), []).verdict).toBe("insufficient-data");
    const a = assessProposal(token, input(), [poolA.address, "Nope111111111111111111111111111111"]);
    expect(a.reasons.join(" ")).toMatch(/unknown pool/);
    expect(a.medianDailyVolumeUsd).toBe(600_000);
  });
  it("aggregatePools: partial days summed and flagged, all-missing days null, close from the largest included pool", () => {
    const a = poolFrom("A", [300, 300, null, ...flat(300, 27)], flat(2));
    const b = poolFrom("B", [100, null, null, ...flat(100, 27)], flat(4));
    const { daily, partialDays } = aggregatePools([a, b], DATES);
    expect(daily[0]).toEqual({ date: DATES[0], volumeUsd: 400, closeUsd: 2 });
    expect(daily[1].volumeUsd).toBe(300);
    expect(partialDays).toEqual([DATES[1]]);
    expect(daily[2].volumeUsd).toBeNull();
  });
  it("canonical full-set aggregate days are missing, never partial", () => {
    const partial = poolFrom("PoolCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC", [null, ...flat(400_000, 29)]);
    const t = makeToken([null, ...flat(1_000_000, 29)], { pools: [poolA, partial] });
    const a = assessProposal(t, input());
    expect(a.partialDays).toEqual([]);
    expect(a.missingDays).toEqual([DATES[0]]);
  });
});

describe("price screen", () => {
  const closes = [...flat(1, 15), ...flat(3, 15)];
  it("counts closes within cap", () => {
    const a = assessProposal(makeToken(flat(1_000_000), { closes }), input({ maxPriceUsd: 2 }));
    expect(a.priceScreen).toMatchObject({
      snapshotWithinCap: true,
      closedDaysWithClose: 30,
      closedDaysWithinCap: 15,
      shareWithinCapPct: 50,
    });
  });
  it("snapshot above its own cap is inconsistent even when volume fits", () => {
    const a = assessProposal(
      makeToken(flat(1_000_000), { closes, priceUsd: 2.5 }),
      input({ maxPriceUsd: 2 }),
    );
    expect(a.verdict).toBe("inconsistent");
    expect(a.reasons.join(" ")).toMatch(/above the proposal's own maximum price/);
    expect(a.maxConsistentBudgetUsd).toBe(3_000_000);
  });
  it("no snapshot price means the cap cannot flip the verdict", () => {
    const a = assessProposal(
      makeToken(flat(1_000_000), { closes, priceUsd: null }),
      input({ maxPriceUsd: 0.5 }),
    );
    expect(a.priceScreen?.snapshotWithinCap).toBeNull();
    expect(a.verdict).toBe("consistent");
  });
  it("close screen alone never changes the verdict", () => {
    const a = assessProposal(
      makeToken(flat(1_000_000), { closes: flat(99), priceUsd: 1 }),
      input({ maxPriceUsd: 2 }),
    );
    expect(a.priceScreen?.closedDaysWithinCap).toBe(0);
    expect(a.verdict).toBe("consistent");
  });
  it("no cap given means no screen; no closes means null share", () => {
    expect(assessProposal(makeToken(), input()).priceScreen).toBeNull();
    const a = assessProposal(makeToken(), input({ maxPriceUsd: 5 }));
    expect(a.priceScreen?.shareWithinCapPct).toBeNull();
  });
});

describe("strict input parsing, cents tolerance, staleness", () => {
  it("accepts plain, grouped, $ and % forms only", () => {
    expect(parseProposalNumber("10,000,000")).toBe(10_000_000);
    expect(parseProposalNumber("$1,234.56")).toBe(1234.56);
    expect(parseProposalNumber("2.5%")).toBe(2.5);
    expect(parseProposalNumber(".5")).toBe(0.5);
    for (const bad of ["2,5", "1,00", "Infinity", "1e9", "0x10", "1 000", "", "1..2", "$2%"]) {
      expect(parseProposalNumber(bad), bad).toBeNaN();
    }
  });
  it("a budget typed as the maximum displayed to cents still fits, in the stated days", () => {
    // True maximum $100.005 over 1 day displays as $100.01 (cents).
    const token = makeToken(flat(1000.05));
    const a = assessProposal(token, input({ budgetUsd: 100.01, durationDays: 1, participationCapPct: 10 }));
    expect(a.maxConsistentBudgetUsd).toBeCloseTo(100.005, 9);
    expect(a.verdict).toBe("consistent");
    expect(a.minimumDaysNeeded).toBe(1);
    expect(budgetFitsCapacity(100.01, 100.005)).toBe(true);
    expect(budgetFitsCapacity(100.02, 100.005)).toBe(false);
  });
  it("huge budgets and prices fail closed", () => {
    expect(assessProposal(makeToken(), input({ budgetUsd: 2e12 })).verdict).toBe("insufficient-data");
    expect(assessProposal(makeToken(), input({ maxPriceUsd: 2e9 })).verdict).toBe("insufficient-data");
  });
  it("window is stale only once it no longer ends yesterday UTC", () => {
    expect(windowIsStale("2026-12-11", new Date("2026-12-12T23:59:00Z"))).toBe(false);
    expect(windowIsStale("2026-12-11", new Date("2026-12-13T00:00:00Z"))).toBe(true);
    expect(windowIsStale("junk", new Date("2026-12-13T00:00:00Z"))).toBe(false);
  });
  it("captured-price reason never claims it is today's price", () => {
    const a = assessProposal(makeToken(flat(1_000_000), { priceUsd: 2.5 }), input({ maxPriceUsd: 2 }));
    expect(a.reasons.join(" ")).toMatch(/captured price/);
    expect(a.reasons.join(" ")).not.toMatch(/start today/);
  });
});
