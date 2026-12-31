// The sentence for members that came or went says only what the engine compared: two periods, not all of history.
import { expect, it } from "vitest";
import { observedClaim } from "../src/claims.ts";
import { codeTitle } from "../src/titles.ts";

it("a member absent from the baseline is not said to have sold nothing before", () => {
  const insight = {
    id: "I1",
    template: "new_lost.v1",
    metric: "revenue",
    period: "2025-03",
    facts: { lost_value: "N1", new_value: "N2" },
    details: { dimension: "event", lost: ["Trade fair"], new: ["none"], baseline: "2025-02" },
  } as unknown as Parameters<typeof observedClaim>[0];
  const defs = [{ id: "revenue", label: "Revenue" }] as unknown as Parameters<typeof observedClaim>[1];
  expect(observedClaim(insight, defs, new Map())?.text).toBe(
    "“Trade fair” brought {{N1}} of Revenue in 2025-02 and nothing in 2025-03; “none” brought {{N2}} of Revenue in 2025-03 and nothing in 2025-02.",
  );
});

it("its title names who came or went, not a change of the whole metric", () => {
  const title = (text: string) =>
    codeTitle(
      {
        type: "improvement",
        claims: [{ text, facts: ["N1"], citations: [], causal_grade: "observed", verified: true }],
      } as unknown as Parameters<typeof codeTitle>[0],
      new Map(),
      [],
    );
  expect(title("“Oasis Mini” brought {{N1}} of Revenue in 2026-12 and nothing in 2026-11.")).toBe(
    "Revenue from “Oasis Mini” in 2026-12, after none in 2026-11",
  );
  expect(title("“A”, “B” brought {{N1}} of Revenue in 2026-11 and nothing in 2026-12.")).toBe("No Revenue from “A” and others in 2026-12");
});
