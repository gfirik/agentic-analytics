// The report's opening (report-schema §6): how the lead metric moved, its biggest movers, and whom to call.
import type { Fact, Report } from "@agentic-analytics/schema";
import { describe, expect, it } from "vitest";
import { curvePath } from "../src/charts/geometry.ts";
import { formatWords } from "../src/format.ts";
import { leadText } from "../src/overview.tsx";

const fact = (id: string, value: number, unit: Fact["unit"] = "currency"): [string, Fact] => [
  id,
  { id, label: id, value, unit, currency: "UZS", computation: { kind: "sql", sql: "" } } as unknown as Fact,
];

const report = (now: number, before: number) => {
  const facts = new Map([
    fact("N1", before),
    fact("N2", now),
    fact("N3", now - before),
    fact("N4", (100 * (now - before)) / before, "percent"),
  ]);
  const r = {
    summary: { headline: "" },
    metrics: [{ id: "revenue", label: "Revenue" }],
    overview: { metric_id: "revenue", period: "2026-12", base: "2026-11", by: [], call: [] },
    scorecard: {
      period: "2026-12",
      rows: [
        {
          metric_id: "revenue",
          value: "N2",
          vs_base: { method: "previous_period", periods: ["2026-11"], change: "N3", change_pct: "N4" },
          yoy: { na: "no_year" },
          series: [
            { period: "2026-11", fact: "N1" },
            { period: "2026-12", fact: "N2" },
          ],
        },
      ],
    },
  } as unknown as Report;
  return leadText(r, facts);
};

describe("the first sentence", () => {
  it("says which way and by how much, never with a sign", () => {
    expect(report(18_108_000, 23_427_500)).toBe("Revenue fell by 5.3 million UZS in December 2026");
    expect(report(23_427_500, 18_108_000)).toBe("Revenue rose by 5.3 million UZS in December 2026");
  });

  it("calls a change under one percent the same", () => {
    expect(report(1005, 1000)).toBe("Revenue stayed about the same in December 2026");
  });

  it("writes a size in words from a million up", () => {
    const f = fact("N", -999_999)[1];
    expect(formatWords(f)).toBe("999,999 UZS");
    expect(formatWords({ ...f, value: -2_500_000_000 })).toBe("2.5 billion UZS");
  });
});

describe("the curve", () => {
  const ys = (d: string) => [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => Number(m[2]));

  it("shows no high or low the numbers don't have", () => {
    const values = [0, 10, 10, 2, 9, 0];
    const d = curvePath(
      values.map((value, at) => ({ at, value })),
      (x) => x * 30,
      (v) => v * 10,
    );
    for (const y of ys(d)) {
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(100);
    }
    expect(d.startsWith("M0.0 0.0C")).toBe(true);
    expect(d.endsWith("150.0 0.0")).toBe(true);
  });
});
