// The quality issues a prompt lists: bounded, worst first, every kind seen before any kind repeats.
import { expect, it } from "vitest";
import { buildFactSheet } from "../src/factsheet.ts";

it("lists at most 20 issues, one of each kind first", () => {
  const many = Array.from({ length: 1800 }, (_, i) => ({ id: `Q${i + 1}`, kind: "missing_value", severity: "medium" }));
  const { quality } = buildFactSheet({
    objective: "Grow",
    period: { from: "2025-01", to: "2025-12", grain: "month" },
    defs: [],
    insights: [],
    decompositions: [],
    facts: new Map(),
    quality: [...many, { id: "Q1801", kind: "future_date", severity: "low" }, { id: "Q1802", kind: "unit_error", severity: "high" }],
  });
  expect(quality).toHaveLength(20);
  expect(quality.slice(0, 3).map((q) => q.id)).toEqual(["Q1802", "Q1", "Q1801"]);
});
