// Comparison and detection rules on hand-built series (analysis-library §2–§3): the calendar year-ago baseline, a break
// against a straight line, one-off spikes, year-over-year on findings, flat series, and new/lost and mix edge cases.
import { describe, expect, it } from "vitest";
import { chooseBaseline } from "../src/baselines.ts";
import { insightChange } from "../src/rank.ts";
import { planRow } from "../src/scorecard.ts";
import { lineSse, outlierZ } from "../src/stats.ts";
import { anomalies, backToLevel, type Insight, mixShift, newLost, periodChange, trendBreak, withYoy } from "../src/templates.ts";
import type { Series } from "../src/types.ts";
import { shiftPeriod, yearAgoPoint } from "../src/windows.ts";

const monthly = (values: number[], start = "2025-01") => values.map((value, i) => ({ period: shiftPeriod(start, "month", i), value }));
const series = (values: number[], extra: Partial<Series> = {}, start = "2025-01"): Series => ({
  id: "revenue",
  metric: "revenue",
  unit: "currency",
  points: monthly(values, start),
  ...extra,
});
const calc = (i: Insight | undefined, name: string) => i?.calcs.find((c) => c.name === name)?.value;
const list = (r: ReturnType<typeof anomalies>): Insight[] => {
  if (!Array.isArray(r)) throw new Error(r.skipped);
  return r;
};
const one = (r: ReturnType<typeof trendBreak>): Insight => {
  if ("skipped" in r) throw new Error(r.skipped);
  return r;
};

describe("same period last year is a calendar period (spec §2)", () => {
  // 2024-09 … 2025-10 without 2025-03: 13 points, value = 100 + months since 2024-09.
  const gap = monthly(
    Array.from({ length: 14 }, (_, i) => 100 + i),
    "2024-09",
  ).filter((p) => p.period !== "2025-03");

  it("a missing month does not move the comparison: 2025-10 is compared with 2024-10, not 2024-09", () => {
    expect(chooseBaseline(gap, gap.length - 1)).toEqual({ method: "same_period_last_year", value: 101, periods: ["2024-10"] });
  });

  it("quarterly rows at month grain compare 12 months back (4 points), and a 13-month span is enough", () => {
    const quarterly = ["2022-09", "2022-12", "2023-03", "2023-06", "2023-09"].map((period, i) => ({ period, value: 10 + i }));
    expect(chooseBaseline(quarterly, 4)).toEqual({ method: "same_period_last_year", value: 10, periods: ["2022-09"] });
  });

  it("a year-ago period with no value falls back to the previous period", () => {
    const without = gap.filter((p) => p.period !== "2024-10");
    expect(chooseBaseline(without, without.length - 1)).toEqual({ method: "previous_period", value: 112, periods: ["2025-09"] });
    expect(yearAgoPoint(without, "2025-10", "month")).toBeUndefined();
    expect(yearAgoPoint(gap, "2025-10", "week")).toBeUndefined();
  });
});

describe("a break has to beat a straight line (8+ periods)", () => {
  const ramp = (n: number) => Array.from({ length: n }, (_, i) => 100 + 10 * i);

  it("least-squares residual, by hand: [1, 2, 4] → 1/6", () => {
    // ȳ = 7/3, Sxy = 3, Sxx = 2, Syy = 42/9 → 42/9 − 9/2 = 1/6
    expect(lineSse([1, 2, 4])).toBeCloseTo(1 / 6, 12);
  });

  it("steady growth over 12 months is not a level shift", () => {
    expect(one(trendBreak(series(ramp(12)))).material).toBe(false);
  });

  it("under 8 periods nothing changes", () => {
    expect(one(trendBreak(series(ramp(7)))).material).toBe(true);
  });

  it("a real step over 8 months still is one", () => {
    expect(one(trendBreak(series([100, 101, 100, 101, 130, 131, 130, 131]))).material).toBe(true);
  });

  it("dates a shift to a period that carried it, not to a near-flat one inside the fall", () => {
    const r = one(trendBreak(series([6472, 6471, 6473, 6245, 6350, 6590, 6500, 6797, 5576, 5526, 3882, 3923])));
    expect(r.material).toBe(true);
    // Not the tenth period, whose own change is under one percent.
    expect(r.calcs.find((c) => c.name === "change")?.value).toBe(5576 - 6797);
  });

  it("a fall in the last two periods is not dated to the flat or rising period before them", () => {
    // The best split with three periods on each side starts at the fifth value, which did not fall.
    expect(one(trendBreak(series([4, 4, 4, 4, 4, 3, 3]))).material).toBe(false);
    expect(one(trendBreak(series([100, 102, 101, 103, 104, 70, 69]))).material).toBe(false);
    // Dated to the period it really fell in, it is still found.
    expect(one(trendBreak(series([100, 102, 101, 103, 70, 69, 70]))).material).toBe(true);
  });
});

describe("anomaly.v1: percent, one-off spikes and flat series", () => {
  it("states the percent change", () => {
    const [april] = list(anomalies(series([41200, 42900, 44100, 36200, 35800, 37000], {}, "2026-01")));
    // 36,200 / 44,100 − 1
    expect(calc(april, "change_pct")).toBeCloseTo(-17.913832, 5);
    expect(april?.roles.change_pct).toEqual({ kind: "calc", name: "change_pct" });
  });

  it("back within 8% of the level before the spike", () => {
    expect(backToLevel(series([1000, 1900, 1010]), "2025-03")).toBe(true); // 10 < 80
    expect(backToLevel(series([1000, 1900, 1100]), "2025-03")).toBe(false); // 100 > 80
    expect(backToLevel(series([0, 900, 0]), "2025-03")).toBe(true);
    expect(backToLevel(series([1000, 1000, 1000]), "2025-03")).toBe(false); // nothing to come back from
  });

  it("zero MAD: the mean absolute deviation stands in", () => {
    // changes [0, 0, 0, 400, −400, 0, 0]; for +400 the others' median is 0, MAD 0, mean deviation 400 / 6
    const found = list(anomalies(series([100, 100, 100, 100, 500, 100, 100, 100])));
    expect(found.map((i) => [i.period, i.direction])).toEqual([
      ["2025-05", "up"],
      ["2025-06", "down"],
    ]);
    expect(calc(found[0], "robust_z")).toBeCloseTo(400 / ((1.2533 * 400) / 6), 9);
    expect(outlierZ(400, [0, 0, 0, -400, 0, 0])).toBeCloseTo(4.787361, 5);
  });

  it("no spread at all: a change past the % and size tests is unusual, and no z is stored", () => {
    const found = list(anomalies(series([100, 100, 100, 100, 100, 150])));
    expect(found.map((i) => i.period)).toEqual(["2025-06"]);
    expect(found[0]?.roles.robust_z).toBeUndefined();
    expect(found[0]?.calcs.map((c) => c.name)).toEqual(["change", "change_pct"]);
    expect(found[0]?.confidence).toBe("medium");
    expect(outlierZ(50, [0, 0, 0, 0])).toBeNaN();
  });

  it("an even ramp has no unusual step, float noise included", () => {
    expect(list(anomalies(series([1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6])))).toEqual([]);
  });
});

describe("one spike near the end", () => {
  it("is not a level shift: the usual level on both sides is the same", () => {
    const r = trendBreak(series([100, 102, 99, 101, 100, 103, 98, 101, 100, 400, 101, 99]));
    expect("skipped" in r ? false : r.material).toBe(false);
    // The same size of move that stays is one.
    expect(one(trendBreak(series([100, 102, 99, 101, 100, 103, 98, 101, 100, 400, 401, 399]))).material).toBe(true);
  });

  it("a member is compared with the period before the spike when one is given", () => {
    const s = series([4000, 4100, 3900, 4000, 9000, 3300]);
    expect(calc(periodChange(s), "change")).toBe(-5700); // against the spike
    const i = periodChange(s, "month", 5, "2025-04");
    expect(calc(i, "change")).toBe(-700); // 3,300 − 4,000
    expect(i?.roles.before).toEqual({ kind: "point", series: "revenue", period: "2025-04" });
  });
});

describe("year-over-year on a whole-metric finding", () => {
  // 2025-01 … 2026-02: 2025-02 is 110, 2026-01 is 100, 2026-02 is 150.
  const s = series([100, 110, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 150]);
  const spike = () => list(anomalies(s)).find((i) => i.period === "2026-02") as Insight;

  it("adds yoy_change and yoy_change_pct with functions the verifier knows", () => {
    const i = withYoy(spike(), s, "month");
    expect(calc(i, "yoy_change")).toBe(40); // 150 − 110
    expect(calc(i, "yoy_change_pct")).toBeCloseTo(36.363636, 5);
    expect(i.calcs.filter((c) => c.name.startsWith("yoy")).map((c) => c.fn)).toEqual(["delta", "pct_change"]);
    expect(i.details.yoy_period).toBe("2025-02");
  });

  it("not for a member, a flagged year-ago period, weeks, or a change already against last year", () => {
    const i = spike();
    expect(withYoy({ ...i, member: { dimension: "d", value: "x" } }, s, "month").roles.yoy_change).toBeUndefined();
    expect(withYoy(i, s, "month", new Set(["2025-02"])).roles.yoy_change).toBeUndefined();
    expect(withYoy(i, s, "week").roles.yoy_change).toBeUndefined();
    const sameYear = { ...i, roles: { ...i.roles, before: { kind: "point" as const, series: s.id, period: "2025-02" } } };
    expect(withYoy(sameYear, s, "month").roles.yoy_change).toBeUndefined();
  });

  it("states no percent against a base that is not positive", () => {
    const loss = series([-5, -5, -5, -5, -5, -5, -5, -5, -5, -5, -5, -5, -5, -20]);
    const i = withYoy(list(anomalies(loss))[0] as Insight, loss, "month");
    expect(calc(i, "yoy_change")).toBe(-15);
    expect(i.roles.yoy_change_pct).toBeUndefined();
  });
});

describe("new_lost.v1 and mix_shift.v1 edge cases", () => {
  const total = series([1000, 1000]);
  const member = (name: string, values: number[]): Series => ({
    ...series(values),
    id: `revenue|c=${name}`,
    member: { dimension: "c", value: name },
  });
  const nl = (members: Series[]) => newLost("revenue", total, members, "2025-01", "2025-02", "c");

  it("a lost member under 1% of the series mean is not material", () => {
    expect(nl([member("tiny", [1, 0]), member("rest", [999, 1000])])?.material).toBe(false); // 1 < 10
  });

  it("is scored on the larger of lost and new", () => {
    const i = nl([member("old", [100, 0]), member("new", [0, 600])]) as Insight;
    expect(i.material).toBe(true);
    expect(insightChange(i)?.value).toBe(600);
  });

  it("states no share shift when a member is negative", () => {
    const members = [member("a", [1000, 1000]), member("b", [-900, -980])];
    expect(mixShift("revenue", total, members, "2025-01", "2025-02", "c")).toBeUndefined();
  });
});

describe("scorecard materiality on a negative base uses its size", () => {
  it("a loss from −10 to −50 is material", () => {
    // changes without the last [0, −1, 1, −1, 1] → MAD 1 → band 2.9652; |−40| / |−10| = 400%
    const row = planRow(series([-10, -10, -11, -10, -11, -10, -50]), "2025-07", "month", "2025-01");
    expect(row?.material).toBe(true);
    expect(row?.calcs.some((c) => c.name === "vs_base_pct")).toBe(false);
  });
});
