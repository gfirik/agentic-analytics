// Which recommendations are worth showing (agent-and-verifier §6): a scenario needs something real to act on, and a
// check that already holds checks nothing. Deterministic, over facts the engine computed.
import type { Fact, Recommendation } from "@agentic-analytics/schema";
import type { z } from "zod";
import type { ScenarioInput } from "./scenario.ts";

type Facts = ReadonlyMap<string, Fact>;

/** How much was lost, as a positive amount: a fall (or the size of one), or a lost member's value. */
function lossOf(f: Fact, facts: Facts): number {
  if (f.computation.fn === "delta" || f.computation.fn?.endsWith("pvm.v1") || f.computation.fn === "pvm_margin.v1") return -f.value;
  if (f.computation.fn === "abs") {
    const of = facts.get(f.computation.inputs?.[0] ?? "");
    return of && of.value < 0 ? f.value : 0;
  }
  return /[: ]lost(?:_value)?(?:$|:)/.test(f.label) ? Math.abs(f.value) : 0;
}

/** Why a scenario has nothing real to act on, else undefined. Unknown ids are left to the engine's own check. */
export function scenarioProblem(s: z.infer<typeof ScenarioInput>, facts: Facts): string | undefined {
  if (s.type === "recover_share") {
    const lost = facts.get(s.lost);
    return lost && !(lossOf(lost, facts) > 0) ? `there is no loss to recover in ${s.lost}` : undefined;
  }
  if (s.type === "remove_excess_rate") {
    const [current, baseline] = [facts.get(s.current), facts.get(s.baseline)];
    return current && baseline && !(current.value > baseline.value) ? "the current rate is not worse than the baseline" : undefined;
  }
  const id = s.type === "price_change" ? s.revenue : s.atRisk;
  const amount = facts.get(id);
  return amount && !(amount.value > 0) ? `the amount in ${id} is not positive` : undefined;
}

const POINT = /^([A-Za-z0-9_]+(?:\[.*\])?)_(\d{4}(?:-\d{2}){0,2}|\d{4}-[QW]\d{1,2})$/;

/**
 * Whether the latest measured period already meets the check: of the threshold's own series (a member's when the
 * threshold is a member's), else of the metric's total.
 */
export function checkAlreadyMet(check: Pick<Recommendation["check"], "metric_id" | "comparator" | "threshold">, facts: Facts): boolean {
  const threshold = facts.get(check.threshold);
  if (!threshold) return false;
  const own = POINT.exec(threshold.label)?.[1];
  const series = own?.split("[")[0] === check.metric_id ? own : check.metric_id;
  let latest: { period: string; value: number } | undefined;
  for (const f of facts.values()) {
    const m = POINT.exec(f.label);
    if (m?.[1] === series && m[2] && (!latest || m[2] > latest.period)) latest = { period: m[2], value: f.value };
  }
  if (!latest) return false;
  if (check.comparator === ">=") return latest.value >= threshold.value;
  if (check.comparator === "<=") return latest.value <= threshold.value;
  return latest.value === threshold.value;
}
