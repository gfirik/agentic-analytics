// The sentence for members that came or went says only what the engine compared: two periods, not all of history.
import { expect, it } from "vitest";
import { observedClaim } from "../src/claims.ts";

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
