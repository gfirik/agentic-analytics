// What each file adds to the sales total (analysis-library §12a): the metric's own query, kept to one file and summed.
import { fragment, ident, type Sql, sql } from "@agentic-analytics/store";

/** One row: the total (`value`) and the first and last period with a sale. `source` gives `period` and `value`. */
export const fileTotal = (source: Sql): Sql =>
  sql`SELECT CAST(coalesce(sum(value), 0) AS DOUBLE) AS value, min(period) AS first, max(period) AS last FROM (${fragment(source)}) AS src`;

/** The first rows of one file, to cite. */
export const fileRows = (table: string, member: string, limit: number): Sql =>
  sql`SELECT _row AS row, CAST(count(*) OVER () AS INTEGER) AS n FROM ${ident(table)} WHERE _member = ${member} AND NOT _is_total ORDER BY _row LIMIT ${limit}`;
