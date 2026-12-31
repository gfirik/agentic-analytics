// V2 for the Pareto and concentration facts (agent-and-verifier §7, analysis-library §11). Such a fact is SQL from a fixed
// template that returns a row per member with the statistic as `value`. V2 runs it again, and also recomputes the statistic
// in code from the members' totals (rules `pareto_class`, `top_n_share`, `hhi`), so a bug in the template's window logic
// is a mismatch and the class counts are recomputed from member values by a second path.
import {
  CONCENTRATION_PARTS,
  curve,
  type Member,
  PARETO_PARTS,
  RANK_PARTS,
  rankOf,
  type StatPart,
  statValue,
} from "@agentic-analytics/analysis";
import type { Fact } from "@agentic-analytics/schema";
import type { Row } from "@agentic-analytics/store";

export interface Recheck {
  readonly computed: number;
  readonly ok: boolean;
  readonly how: string;
}

const PARTS: readonly string[] = [...PARETO_PARTS, ...CONCENTRATION_PARTS, ...RANK_PARTS];
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** The rule a statistic is checked by: the Pareto classes and what the curve leaves out, the top-N shares, one member's rank, or the HHI. */
const ruleOf = (part: StatPart): string =>
  part === "hhi" ? "hhi" : rankOf(part) ? "member_rank" : part.startsWith("top") ? "top_n_share" : "pareto_class";

/** The stat description of a fact, when it is one of these facts (`params.stat`). */
export function statOf(f: Fact): { part: StatPart; a: number; b: number; member?: unknown } | undefined {
  const s = f.computation.params?.stat;
  if (typeof s !== "object" || s === null) return undefined;
  const r = s as Record<string, unknown>;
  const [a, b] = [num(r.a_cut), num(r.b_cut)];
  return typeof r.part === "string" && PARTS.includes(r.part) && a !== undefined && b !== undefined
    ? { part: r.part as StatPart, a, b, member: r.member }
    : undefined;
}

/** `rows` are what the fact's own SQL returned when it was run again. */
export function recheckStat(
  rows: readonly Row[],
  f: Fact,
  stat: { part: StatPart; a: number; b: number; member?: unknown },
  same: (a: number, b: number) => boolean,
): Recheck {
  // A member whose metric has no value over the window (every row's measure missing: its total is NULL) has no value to
  // rank or to count as non-positive; the template's `total > 0` and `total <= 0` leave it out the same way.
  const members: Member[] = rows.flatMap((r) => (r.total === null ? [] : [{ key: r.key as string | null, total: Number(r.total) }]));
  const rerun = Number(rows[0]?.value ?? 0);
  const computed = statValue(stat.part, members, { a: stat.a, b: stat.b });
  const how = ruleOf(stat.part);
  if (computed === undefined) return { computed: Number.NaN, ok: false, how: `${how}: the statistic is not stated over these members` };
  const rank = rankOf(stat.part);
  // A right number under the wrong name is a wrong number.
  if (rank !== undefined && curve(members).positive[rank - 1]?.key !== stat.member)
    return { computed, ok: false, how: `${how}: another member holds this rank` };
  return { computed, ok: same(f.value, rerun) && same(f.value, computed), how: `${how} (SQL re-run ${rerun}, members recomputed)` };
}
