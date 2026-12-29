import type { Fact, MetricDef } from "@agentic-analytics/schema";
import { describe, expect, it } from "vitest";
import { observedClaim } from "../src/claims.ts";
import { checkAlreadyMet, scenarioProblem } from "../src/guards.ts";
import { codeTitle } from "../src/index.ts";
import { literalBraces } from "../src/text-rules.ts";

const fact = (id: string, value: number, extra: Partial<Fact> = {}, fn?: string, inputs?: string[]): Fact => ({
  id,
  label: `f_${id}`,
  value,
  unit: "currency",
  computation: fn ? { kind: "function", fn, inputs: inputs ?? [] } : { kind: "sql", sql: "select 1" },
  citations: [],
  verified: false,
  ...extra,
});
const map = (...f: Fact[]) => new Map(f.map((x) => [x.id, x]));

describe("recommendation guards (agent-and-verifier §6)", () => {
  const facts = map(
    fact("N1", -500, {}, "delta"),
    fact("N2", 500, {}, "delta"),
    fact("N3", 500, {}, "abs", ["N1"]),
    fact("N4", 500, {}, "abs", ["N2"]),
    fact("N5", 3.4),
    fact("N6", 1.2),
    fact("N7", -4651),
  );
  const range = { low: 0.3, high: 0.9 };

  it("recovers only a real loss", () => {
    for (const lost of ["N1", "N3"]) expect(scenarioProblem({ type: "recover_share", lost, ...range }, facts)).toBeUndefined();
    for (const lost of ["N2", "N4"])
      expect(scenarioProblem({ type: "recover_share", lost, ...range }, facts)).toMatch(/no loss to recover/);
  });

  it("removes only an excess, and retains or reprices only a positive amount", () => {
    const rate = (current: string, baseline: string) =>
      scenarioProblem({ type: "remove_excess_rate", current, baseline, base: "N5", ...range }, facts);
    expect(rate("N5", "N6")).toBeUndefined();
    expect(rate("N6", "N5")).toMatch(/not worse than the baseline/);
    expect(scenarioProblem({ type: "retain_at_risk", atRisk: "N7", ...range }, facts)).toMatch(/not positive/);
    expect(scenarioProblem({ type: "price_change", revenue: "N7", ...range }, facts)).toMatch(/not positive/);
  });

  it("refuses a check the latest period already meets", () => {
    const points = map(
      fact("N1", 100, { label: "revenue_2026-03", metric_id: "revenue" }),
      fact("N2", 80, { label: "revenue_2026-06", metric_id: "revenue" }),
      fact("N3", 80, { label: "revenue_2026-04", metric_id: "revenue" }),
      fact("N4", 5, { label: "revenue[channel=web]_2026-06", metric_id: "revenue" }),
    );
    const check = (comparator: ">=" | "<=", threshold: string) => checkAlreadyMet({ metric_id: "revenue", comparator, threshold }, points);
    expect(check(">=", "N1")).toBe(false); // latest 80 < 100
    expect(check(">=", "N3")).toBe(true); // latest 80 >= 80
    expect(check("<=", "N1")).toBe(true); // latest 80 <= 100
    expect(check(">=", "N4")).toBe(true); // a member's threshold is compared with the member's own latest: 5 >= 5
  });

  it("braces in data text cannot read as a placeholder", () => {
    expect(literalBraces("Acme {{N1}} Ltd")).toBe("Acme {\u200b{N1}\u200b} Ltd");
  });
});

describe("year over year in the observed claim (agent-and-verifier §5)", () => {
  const sql = (id: string, period: string, value: number) => fact(id, value, { label: `revenue_${period}` });
  // 37,000 − 45,000 = −8,000; 8,000 / 45,000 = 17.8%.
  const facts = map(
    sql("A", "2026-05", 35800),
    sql("B", "2026-06", 37000),
    sql("Y", "2025-06", 45000),
    fact("D", 1200, { label: "revenue_2026-06:change" }, "delta", ["B", "A"]),
    fact("Z", -8000, { label: "revenue_2026-06:yoy_change" }, "delta", ["B", "Y"]),
  );
  const insight = {
    template: "period_change.v1",
    metric: "revenue",
    period: "2026-06",
    facts: { before: "A", after: "B", change: "D", yoy_change: "Z", yoy_magnitude: "M", yoy_magnitude_pct: "P" },
    details: {},
  } as unknown as Parameters<typeof observedClaim>[0];

  it("says which way it moved and against which period, with sizes as facts", () => {
    const c = observedClaim(insight, [], facts);
    expect(c?.text).toContain("Compared with 2025-06, it is down {{M}} ({{P}}).");
    expect(c?.facts).toEqual(["A", "B", "D", "M", "P"]);
  });
});

describe("code-written titles (agent-and-verifier §7)", () => {
  const claim = (text: string) => ({ text, facts: ["N1"], citations: [], causal_grade: "observed" as const, verified: true });

  it("names the member a change is about: one country's fall is not the total's", () => {
    const facts = map(
      fact("N1", -500, {
        metric_id: "revenue",
        label: "I3 period_change.v1 revenue|country=Denmark 2011-11:change",
        computation: { kind: "function", fn: "delta" },
      }),
    );
    const defs = [{ id: "revenue", label: "Revenue" }] as MetricDef[];
    expect(codeTitle({ claims: [claim("x")], type: "regression" }, facts, defs)).toBe("Revenue for “Denmark” fell in 2011-11");
  });

  it("names the top member, the metric and the period of a concentration finding", () => {
    // The share fact is SQL over all members: it names no metric, so the claim's own words do.
    const facts = map(fact("N1", 48.3, { label: "top1_share.product_2026-06", unit: "percent" }));
    const title = (text: string) => codeTitle({ claims: [claim(text)], type: "concentration_risk" }, facts, []);
    expect(title("“Espresso” made up {{N1}} of Revenue in 2026-06.")).toBe("Revenue depends heavily on “Espresso” in 2026-06");
    expect(title("“Espresso” made up {{N1}} of Units sold in 2026-Q2, up from last year.")).toBe(
      "Units sold depends heavily on “Espresso” in 2026-Q2",
    );
  });
});
