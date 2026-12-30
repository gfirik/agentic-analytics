// What the drops leave behind (agent-and-verifier §7, the cascade): the note on an empty recommendations section, and
// the assumptions and caveats that lost what they were about.
import { statesDecemberStep } from "@agentic-analytics/agent";
import type { Assumption, Fact, Finding, Report } from "@agentic-analytics/schema";

/**
 * The note on an empty recommendations section (report-schema §1). Recommendations that reached this stage and
 * were all dropped here read as "none passed"; a note DECIDE set stays; any shipped recommendation clears it.
 */
export function noteAfterVerify(draft: Report, findings: number, kept: number): Pick<Report, "recommendations_note"> {
  if (kept > 0 || findings === 0 || draft.summary.no_numbers) return {};
  if (draft.recommendations.length > 0) return { recommendations_note: "none_passed" };
  return draft.recommendations_note ? { recommendations_note: draft.recommendations_note } : {};
}

/**
 * Assumptions after VERIFY: references to dropped findings go. An engine caveat follows what justifies it: the
 * seasonal one stays only on a finding that still has a claim comparing November with December, and a caveat left with
 * no finding to qualify is removed, so no orphan caveat stays in the report. Other assumptions stay as they were.
 */
export function liveAssumptions(
  assumptions: readonly Assumption[],
  findings: readonly Finding[],
  facts: ReadonlyMap<string, Fact>,
  live: ReadonlySet<string>,
): Assumption[] {
  const justified = (id: string, caveat: Assumption["caveat"]) =>
    caveat !== "seasonal" || (findings.find((f) => f.id === id)?.claims ?? []).some((c) => statesDecemberStep(c, facts));
  return assumptions
    .map((a) => ({ ...a, affects: a.affects.filter((x) => live.has(x) && justified(x, a.caveat)) }))
    .filter((a) => !a.caveat || a.affects.length > 0);
}

/** A finding no longer lists a caveat that stopped applying to it (the caveat's `affects` is the source of truth). */
export function withoutLostCaveats(findings: readonly Finding[], drafted: readonly Assumption[], kept: readonly Assumption[]): Finding[] {
  const caveats = new Set(drafted.filter((a) => a.caveat).map((a) => a.id));
  const applies = (id: string, finding: string) => kept.find((a) => a.id === id)?.affects.includes(finding) ?? false;
  return findings.map((f) => ({ ...f, assumptions: f.assumptions.filter((id) => !caveats.has(id) || applies(id, f.id)) }));
}
