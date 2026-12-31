// Profiling SQL (ingestion spec §5). Every template takes checked identifiers and parameters only.
import { fragment, ident, idents, type Sql, sql } from "@agentic-analytics/store";

const detail = sql`NOT _is_total`;

export const columnStats = (table: string, column: string): Sql =>
  sql`SELECT count(*) AS n, count(${ident(column)}) AS non_null, count(DISTINCT ${ident(column)}) AS distinct_count,
      min(${ident(column)})::VARCHAR AS min_value, max(${ident(column)})::VARCHAR AS max_value
      FROM ${ident(table)} WHERE ${fragment(detail)}`;

export const topValues = (table: string, column: string, limit = 5): Sql =>
  sql`SELECT ${ident(column)}::VARCHAR AS value, count(*) AS n FROM ${ident(table)}
      WHERE ${fragment(detail)} AND ${ident(column)} IS NOT NULL GROUP BY 1 ORDER BY n DESC, value LIMIT ${limit}`;

export const numericCenter = (table: string, column: string): Sql =>
  sql`SELECT median(${ident(column)})::DOUBLE AS median, mad(${ident(column)})::DOUBLE AS mad FROM ${ident(table)} WHERE ${fragment(detail)}`;

/** Robust outliers: |x − median| / (1.4826 · MAD) > threshold (spec §5: 5). */
export const madOutliers = (table: string, column: string, median: number, mad: number, threshold = 5): Sql =>
  sql`SELECT _row FROM ${ident(table)} WHERE ${fragment(detail)} AND ${ident(column)} IS NOT NULL
      AND abs(${ident(column)} - ${median}) / (1.4826 * ${mad}) > ${threshold} ORDER BY _row`;

export const tableCounts = (table: string): Sql =>
  sql`SELECT count(*) AS row_count, count(*) FILTER (WHERE ${fragment(detail)}) AS detail_rows, count(*) FILTER (WHERE _is_total) AS total_rows
      FROM ${ident(table)}`;

/** Rows beyond the first of each group of identical values over `columns` (exact duplicates, or on a key). */
export const duplicateRows = (table: string, columns: readonly string[]): Sql =>
  sql`SELECT coalesce(sum(c - 1), 0)::BIGINT AS duplicates FROM (
        SELECT count(*) AS c FROM ${ident(table)} WHERE ${fragment(detail)} GROUP BY ${idents(columns)})`;

/**
 * The last date that counts as history (ingestion spec §5, future dates): `today`, or, when some rows are dated after
 * today inside today's own period at the job grain, the day before that period starts. Like a part-period that stops
 * early, a period that is partly in the future can't be measured whole, so it is dropped and the report says so.
 */
export const dateCutoff = (table: string, column: string, today: string, grain: "day" | "week" | "month" | "quarter" | "year"): Sql => {
  const unit = { text: `'${grain}'`, params: [] };
  return sql`SELECT CASE WHEN EXISTS (SELECT 1 FROM ${ident(table)} WHERE ${fragment(detail)} AND ${ident(column)}::DATE > ${today}::DATE
        AND date_trunc(${fragment(unit)}, ${ident(column)}::DATE) = date_trunc(${fragment(unit)}, ${today}::DATE))
      THEN (date_trunc(${fragment(unit)}, ${today}::DATE) - INTERVAL 1 DAY)::DATE::VARCHAR ELSE ${today} END AS cutoff`;
};

/**
 * Coverage of the date column. Rows dated after `cutoff` (see `dateCutoff`) are not history: they leave the first/last
 * date, the grain and the missing periods, so no period after it is ever measured. The future-date rule still lists them.
 */
export const dateCoverage = (table: string, column: string, cutoff?: string): Sql =>
  sql`SELECT min(${ident(column)})::DATE::VARCHAR AS first, max(${ident(column)})::DATE::VARCHAR AS last,
      count(DISTINCT ${ident(column)}::DATE) AS days, count(DISTINCT date_trunc('week', ${ident(column)})) AS weeks,
      count(DISTINCT date_trunc('month', ${ident(column)})) AS months,
      count(*) FILTER (WHERE day(${ident(column)}) <> 1) AS not_first_of_month,
      count(DISTINCT dayofweek(${ident(column)})) AS weekdays
      FROM ${ident(table)} WHERE ${fragment(detail)} AND ${ident(column)} IS NOT NULL${cutoff ? fragment(sql` AND ${ident(column)}::DATE <= ${cutoff}::DATE`) : fragment(sql``)}`;

/**
 * First and last month of a table whose period is a year and a month column (semantics §2.1 "Period parts"), dated as
 * the metric compiler dates its rows (`timeExpr`): the first day of the month, January for a year alone, and no date
 * for a month outside 1–12.
 */
/** The date of a year/month period-parts row (see `periodPartsCoverage`): null for a month outside 1–12. */
const periodPartsDate = (year: string, month?: string): Sql => {
  const y = sql`CAST(${ident(year)} AS INTEGER)`;
  return month
    ? sql`CASE WHEN CAST(${ident(month)} AS INTEGER) BETWEEN 1 AND 12 THEN make_date(${fragment(y)}, CAST(${ident(month)} AS INTEGER), 1) END`
    : sql`make_date(${fragment(y)}, 1, 1)`;
};

/**
 * First and last month of a table whose period is a year and a month column (semantics §2.1 "Period parts"), dated as
 * the metric compiler dates its rows (`timeExpr`): the first day of the month, January for a year alone, and no date
 * for a month outside 1–12. Months after the month of `today` are not history and are left out.
 */
export const periodPartsCoverage = (table: string, year: string, month: string | undefined, today: string): Sql => {
  const date = periodPartsDate(year, month);
  return sql`SELECT min(${fragment(date)})::VARCHAR AS first, max(${fragment(date)})::VARCHAR AS last
      FROM ${ident(table)} WHERE ${fragment(detail)} AND ${fragment(date)} <= date_trunc('month', ${today}::DATE)`;
};

/** Detail rows of a year/month table dated in a month after today's month. */
export const futurePeriodPartsRows = (table: string, year: string, month: string | undefined, today: string): Sql =>
  sql`SELECT _row FROM ${ident(table)} WHERE ${fragment(detail)} AND ${fragment(periodPartsDate(year, month))} > date_trunc('month', ${today}::DATE) ORDER BY _row`;

const STEP = { day: "1 DAY", week: "1 WEEK", month: "1 MONTH" } as const;
const FORMAT = { day: "%Y-%m-%d", week: "%Y-%m-%d", month: "%Y-%m" } as const;

/**
 * Periods at the data's grain (spec §5) between the first and last date with no detail rows at all, capped.
 * Weeks are ISO weeks named by their Monday. Grain names come from a fixed set, never from input.
 */
export const missingPeriods = (
  table: string,
  column: string,
  first: string,
  last: string,
  grain: "day" | "week" | "month",
  limit = 500,
): Sql => {
  const unit = { text: `'${grain}'`, params: [] };
  const step = { text: `INTERVAL ${STEP[grain]}`, params: [] };
  const format = { text: `'${FORMAT[grain]}'`, params: [] };
  return sql`WITH present AS (SELECT DISTINCT strftime(date_trunc(${fragment(unit)}, ${ident(column)}), ${fragment(format)}) AS p FROM ${ident(table)}
      WHERE ${fragment(detail)} AND ${ident(column)} IS NOT NULL),
    expected AS (SELECT strftime(g, ${fragment(format)}) AS p
      FROM generate_series(date_trunc(${fragment(unit)}, ${first}::DATE), date_trunc(${fragment(unit)}, ${last}::DATE), ${fragment(step)}) AS s(g))
    SELECT p FROM expected WHERE p NOT IN (SELECT p FROM present) ORDER BY p LIMIT ${limit}`;
};

/** Implausibility: values within ±0.15 of a power of ten (10, 100, 1000) times the column median. */
export const powerOfTenJumps = (table: string, column: string, median: number): Sql =>
  sql`SELECT _row, ${ident(column)}::DOUBLE AS value, round(log10(${ident(column)} / ${median}))::INTEGER AS k
      FROM ${ident(table)} WHERE ${fragment(detail)} AND ${ident(column)} > 0
        AND abs(log10(${ident(column)} / ${median}) - round(log10(${ident(column)} / ${median}))) < 0.15
        AND round(log10(${ident(column)} / ${median})) BETWEEN 1 AND 3
      ORDER BY _row`;

/** Values at least half a decade away from the median (either side): many of them means a multi-modal column. */
export const farFromMedian = (table: string, column: string, median: number): Sql =>
  sql`SELECT count(*) AS n FROM ${ident(table)} WHERE ${fragment(detail)} AND ${ident(column)} > 0 AND abs(log10(${ident(column)} / ${median})) >= 0.5`;

export const negativeRows = (table: string, column: string): Sql =>
  sql`SELECT _row FROM ${ident(table)} WHERE ${fragment(detail)} AND ${ident(column)} < 0 ORDER BY _row`;

/** How many rows of a table made of several files came from each. */
export const rowsPerMember = (union: string): Sql =>
  sql`SELECT _member AS id, CAST(count(*) AS INTEGER) AS n FROM ${ident(union)} WHERE ${fragment(detail)} GROUP BY _member`;

/** Rows with a quantity whose amount is zero: goods given for nothing, or a price nobody filled in. */
export const freeRows = (table: string, quantity: string, amount: string): Sql =>
  sql`SELECT _row FROM ${ident(table)} WHERE ${fragment(detail)} AND ${ident(quantity)} > 0 AND ${ident(amount)} = 0 ORDER BY _row`;

/** Detail rows where the column is empty. */
export const nullRows = (table: string, column: string): Sql =>
  sql`SELECT _row FROM ${ident(table)} WHERE ${fragment(detail)} AND ${ident(column)} IS NULL ORDER BY _row`;

/**
 * Identifier shapes: each letter prefix of a "letters + digits" value ("C" for "C489434") with its count and first
 * rows, plus the count of plain-digit values (prefix ''). Values of any other shape are not counted.
 */
export const idPrefixes = (table: string, column: string): Sql =>
  sql`SELECT upper(regexp_extract(${ident(column)}::VARCHAR, '^([A-Za-z]*)-?[0-9]+$', 1)) AS prefix, count(*) AS n,
        list(_row ORDER BY _row)[1:20] AS rows
      FROM ${ident(table)} WHERE ${fragment(detail)} AND regexp_full_match(${ident(column)}::VARCHAR, '[A-Za-z]{0,3}-?[0-9]+')
      GROUP BY 1 ORDER BY 1`;

/** Percent columns hold fractions, so a rate above 100% is a value above 1. */
export const aboveOneRows = (table: string, column: string): Sql =>
  sql`SELECT _row FROM ${ident(table)} WHERE ${fragment(detail)} AND ${ident(column)} > 1 ORDER BY _row`;

/**
 * Rows of a cumulative column whose value is below the previous period's, within the same calendar year and the same
 * member of every dimension column (ingestion spec §5, cumulative columns). Rows sharing a date are ordered by row.
 */
export const fallingCumulativeRows = (table: string, column: string, date: string, dims: readonly string[]): Sql => {
  const partition = dims.length ? sql`, ${idents(dims)}` : sql``;
  return sql`SELECT _row FROM (
      SELECT _row, ${ident(column)} AS v,
        lag(${ident(column)}) OVER (PARTITION BY year(${ident(date)}::DATE)${fragment(partition)} ORDER BY ${ident(date)}::DATE, _row) AS prev
      FROM ${ident(table)} WHERE ${fragment(detail)} AND ${ident(column)} IS NOT NULL AND ${ident(date)} IS NOT NULL)
    WHERE v < prev ORDER BY _row`;
};

/** Detail rows of a text-like column whose value names a refund or return (`pattern` is an RE2 pattern, matched without case). */
export const refundMarkerCount = (table: string, column: string, pattern: string): Sql =>
  sql`SELECT count(*) AS n FROM ${ident(table)} WHERE ${fragment(detail)} AND regexp_matches(${ident(column)}::VARCHAR, ${pattern}, 'i')`;

export const futureDateRows = (table: string, column: string, today: string): Sql =>
  sql`SELECT _row FROM ${ident(table)} WHERE ${fragment(detail)} AND ${ident(column)}::DATE > ${today}::DATE ORDER BY _row`;

/** Jaro–Winkler similarity of each pair, in the order given. */
export const similarities = (pairs: readonly (readonly [string, string])[]): Sql =>
  sql`SELECT jaro_winkler_similarity(a, b) AS s
      FROM (SELECT unnest(${JSON.stringify(pairs.map((p) => p[0]))}::VARCHAR[]) AS a, unnest(${JSON.stringify(pairs.map((p) => p[1]))}::VARCHAR[]) AS b,
        generate_subscripts(${JSON.stringify(pairs.map((p) => p[0]))}::VARCHAR[], 1) AS i) ORDER BY i`;

/** Rate-named plain-number columns hold percentage points, so above 100 is implausible. */
export const aboveHundredRows = (table: string, column: string): Sql =>
  sql`SELECT _row FROM ${ident(table)} WHERE ${fragment(detail)} AND ${ident(column)} > 100 ORDER BY _row`;

export const distinctValues = (table: string, column: string): Sql =>
  sql`SELECT ${ident(column)}::VARCHAR AS raw, count(*) AS n FROM ${ident(table)}
      WHERE ${fragment(detail)} AND ${ident(column)} IS NOT NULL GROUP BY 1 ORDER BY 1`;

/**
 * Pairs of distinct normalized names with Jaro–Winkler similarity at or above `min` (DuckDB built-in). Names whose
 * lengths are too far apart can't reach `min`, so they are never compared: Jaro is at most (2 + r) / 3 for the length
 * ratio r = shorter / longer, and the prefix bonus at most 0.4 (1 − Jaro), so JW ≥ min needs r ≥ 5 min − 4 (0.6 at
 * 0.92). Lengths are in bytes, as DuckDB compares them. The band is a hair wider than the bound, so a pair right on it
 * ("abcdef", "abcdefghij": exactly 0.92) is still compared despite floating-point error. Without the band the join
 * compares every pair: tens of thousands of item names took over half a minute.
 */
export const similarPairs = (names: readonly string[], min: number): Sql => {
  const ratio = 5 * min - 4 - 1e-9;
  return sql`WITH v AS (SELECT DISTINCT unnest(${JSON.stringify(names)}::VARCHAR[]) AS n), w AS (SELECT n, strlen(n) AS l FROM v)
      SELECT a.n AS a, b.n AS b, jaro_winkler_similarity(a.n, b.n) AS s FROM w a JOIN w b
        ON a.n < b.n AND b.l >= a.l * ${ratio} AND a.l >= b.l * ${ratio}
      WHERE jaro_winkler_similarity(a.n, b.n) >= ${min} ORDER BY a, b`;
};
