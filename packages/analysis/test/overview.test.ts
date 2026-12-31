import { describe, expect, it } from "vitest";
import { calls, movers } from "../src/overview.ts";
import type { Series } from "../src/types.ts";

const MONTHS = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08"];
const series = (name: string | null, values: readonly number[]): Series => ({
  id: name === null ? "revenue" : `revenue|customer=${name}`,
  metric: "revenue",
  unit: "currency",
  ...(name === null ? {} : { member: { dimension: "customer", value: name === "" ? null : name } }),
  points: values.map((value, i) => ({ period: MONTHS[i] ?? "", value })),
});

// Totals of 1,000 a month: a line is worth telling from 10 up.
const total = series(null, [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000]);

describe("overview movers (analysis-library §12a)", () => {
  it("lists the largest moves in money, falls and rises together, and never a group without a name", () => {
    const got = movers(
      [
        series("Small", [0, 0, 0, 0, 0, 0, 50, 45]),
        series("Rise", [0, 0, 0, 0, 0, 0, 100, 180]),
        series("Fall", [0, 0, 0, 0, 0, 0, 400, 100]),
        series("(other)", [0, 0, 0, 0, 0, 0, 900, 0]),
        series("", [0, 0, 0, 0, 0, 0, 900, 0]),
        series("Same", [0, 0, 0, 0, 0, 0, 70, 70]),
      ],
      total,
      "2026-07",
      "2026-08",
    );
    expect(got.map((s) => s.member?.value)).toEqual(["Fall", "Rise"]);
  });
});

describe("customers to call (analysis-library §12a)", () => {
  it("puts those who stopped first, then those under 60% of their usual amount, the most money first", () => {
    const got = calls(
      [
        series("Steady", [100, 100, 100, 100, 100, 100, 100, 90]),
        series("Less", [100, 100, 100, 100, 100, 100, 100, 55]),
        series("A little less", [100, 100, 100, 100, 100, 100, 100, 60]),
        series("Much less", [300, 300, 300, 300, 300, 300, 300, 100]),
        series("Stopped", [50, 60, 70, 80, 50, 60, 0, 0]),
      ],
      total,
      "2026-08",
    );
    expect(got.map((c) => [c.series.member?.value, c.reason, c.last])).toEqual([
      ["Stopped", "stopped", "2026-06"],
      ["Much less", "less", "2026-08"],
      ["Less", "less", "2026-08"],
    ]);
    // Usual is the mean of the six periods up to the last purchase: (50 + 60 + 70 + 80 + 50 + 60) ÷ 6 = 61.67.
    expect((got[0]?.usual ?? []).reduce((a, p) => a + p.value, 0) / 6).toBeCloseTo(61.6667, 3);
  });

  it("does not call a customer who comes every second month late, nor a new one, nor a tiny one", () => {
    const got = calls(
      [
        series("Every second", [100, 0, 100, 0, 100, 0, 100, 0]),
        series("New", [0, 0, 0, 0, 0, 0, 500, 10]),
        series("Tiny", [5, 5, 5, 5, 5, 5, 5, 0]),
        series("Refunded", [100, 100, 100, 100, 100, 100, 100, -20]),
      ],
      total,
      "2026-08",
    );
    expect(got).toEqual([]);
  });
});
