// Top-N shares and the Herfindahl–Hirschman index (analysis-library §11.2), over the positive keyed members.
import { fragment, type Sql, sql } from "@agentic-analytics/store";
import { memberCtes, statFact, statRow } from "./member-totals.sql.ts";
import { PARETO_EXPR } from "./pareto.sql.ts";
import { type ConcentrationPart, type ParetoCuts, RANKS, type RankPart, type StatPart, type TopN } from "./pareto.ts";

const top = (n: TopN) => `(SELECT coalesce(sum(total ORDER BY rn), 0) FROM curve WHERE rn <= ${n}) / NULLIF((SELECT t FROM tot), 0) * 100`;

/** The SQL expression of each concentration statistic. The top-N shares are stated by the caller only above N members. */
export const CONCENTRATION_EXPR: Readonly<Record<ConcentrationPart, string>> = {
  top1_share: top(1),
  top3_share: top(3),
  top5_share: top(5),
  top10_share: top(10),
  // Summed in a fixed order: a parallel sum of doubles differs in its last bits from run to run (found by the resume test).
  hhi: "(SELECT sum(power(total / NULLIF((SELECT t FROM tot), 0), 2) ORDER BY total DESC, key) FROM pos)",
};

/** The value of the member at each rank, and its share of the positive total. NULL (never stated) with fewer members. */
const RANK_EXPR = Object.fromEntries(
  RANKS.flatMap((n) => {
    const own = `(SELECT total FROM curve WHERE rn = ${n})`;
    return [
      [`rank${n}_value`, own],
      [`rank${n}_share`, `${own} / NULLIF((SELECT t FROM tot), 0) * 100`],
    ];
  }),
) as Record<RankPart, string>;

const EXPR: Readonly<Record<StatPart, string>> = { ...PARETO_EXPR, ...CONCENTRATION_EXPR, ...RANK_EXPR };

/** The names of the largest members, largest first, in the order the ranks are given. */
export const largestSql = (source: Sql, dimension: string, cuts: ParetoCuts): Sql =>
  sql`WITH ${fragment(memberCtes(source, dimension, cuts))}
SELECT key FROM curve WHERE rn <= ${RANKS.length} ORDER BY rn`;

/** A concentration statistic as a fact's SQL over `source` (the metric grouped by period and `dimension` for the window). */
export const concentrationSql = (source: Sql, dimension: string, part: ConcentrationPart | RankPart, cuts: ParetoCuts): Sql =>
  statFact(source, dimension, cuts, EXPR[part]);

/** Every statistic of a window in one row (`pareto` and `concentration` parts, keyed by part name). */
export const windowStatsSql = (source: Sql, dimension: string, cuts: ParetoCuts): Sql => statRow(source, dimension, cuts, EXPR);
