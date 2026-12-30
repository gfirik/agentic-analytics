// Reading a profiled table by its roles and its grouping columns (metric-layer §2 steps 4–5): shared by the KPI pack
// (kpi-pack.ts) and the fallbacks and model drafts (draft.ts).
import { namesMonths, type ProfileSummary, type Role } from "@agentic-analytics/profile";
import type { MetricDef } from "@agentic-analytics/schema";
import { screen } from "@agentic-analytics/schema";
import { PERIOD_COLUMN } from "./catalog.ts";

/** Values that mark a refund or a cancellation (also in Russian and Uzbek). */
export const REFUND_VALUE = /refund|return|cancel|chargeback|возврат|отмен|qaytar/i;

/** Grouping columns can have many values: the analysis keeps the top members and an "(other)" bucket. */
export const MAX_GROUPING_VALUES = 2000;
/** A category with at least this many distinct values per row (and more than 50) is an identifier, not a grouping. */
export const ID_LIKE_SHARE = 0.5;
/** Below this many rows the per-row share says nothing (60 customers in 100 rows is still a grouping). */
export const ID_LIKE_MIN_ROWS = 500;

export type ProfiledTable = ProfileSummary["tables"][number];

/**
 * The column a table's metrics are measured per period by: its date column, or the catalog's stand-in `_period` when
 * its period is a year and a month column (semantics §2.1 "Period parts"). Undefined for a table with neither.
 */
export function timeColumn(summary: ProfileSummary, table: ProfiledTable): string | undefined {
  if (table.date_column) return table.date_column;
  return summary.semantics?.roles.find((r) => r.table_id === table.table_id)?.period_parts ? PERIOD_COLUMN : undefined;
}

/**
 * The columns a change can be explained by (customer, channel, product, …): categories with 2 to
 * MAX_GROUPING_VALUES values, except a refund/return status column (a filter rather than a grouping), months' names and id-like columns.
 */
export function groupingColumns(table: ProfiledTable, statusCol?: ProfiledTable["columns"][number]): string[] {
  const status = statusCol ?? table.columns.find((c) => c.type === "category" && c.top_values.some((v) => REFUND_VALUE.test(v.value)));
  return (
    table.columns
      .filter((c) => c.type === "category" && c !== status && c.distinct_count >= 2 && c.distinct_count <= MAX_GROUPING_VALUES)
      .filter(
        (c) =>
          !namesMonths(
            c.label,
            c.top_values.map((v) => v.value),
          ),
      )
      // A column whose header addresses a model is never a grouping: its name would reach the planner as a dimension,
      // and a definition naming it is refused, which would cost the metric itself (security §3).
      .filter((c) => !screen(c.label) && !screen(c.name))
      // An id-like column (an invoice number, an email: nearly one value per row) explains nothing and multiplies the
      // member series; a grouping repeats its values across rows.
      .filter((c) => c.distinct_count <= 50 || table.detail_rows < ID_LIKE_MIN_ROWS || c.distinct_count < ID_LIKE_SHARE * table.detail_rows)
      .map((c) => c.name)
  );
}

/** A drafted sum, count or average gets every grouping column of its table, after the ones it named. */
export function withGroupingDimensions(def: MetricDef, summary: ProfileSummary): MetricDef {
  if (!["sum", "count", "count_distinct", "avg"].includes(def.type) || !def.table) return def;
  const table = summary.tables.find((t) => t.name === def.table);
  if (!table) return def;
  const have = def.dimensions ?? [];
  // A column the metric's filter pins to one value (`channel = 'wholesale'`) has a single member, whose series is
  // the metric itself: splitting by it only restates the whole-metric change.
  const pinned = (c: string) =>
    (def.filters ?? []).some((f) => new RegExp(`(^|[^\\w"])"?${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"?\\s*=\\s*'`).test(f));
  const add = groupingColumns(table).filter((c) => !have.includes(c) && !pinned(c));
  return add.length ? { ...def, dimensions: [...have, ...add] } : def;
}

/** The table's columns that have a role, best score first (semantics §1: roles replaced the header regexes of M4). */
export function withRole(summary: ProfileSummary, table: ProfiledTable, ...roles: Role[]): ProfiledTable["columns"] {
  const detected = summary.semantics?.roles.find((r) => r.table_id === table.table_id);
  if (!detected) return [];
  return detected.columns
    .filter((c) => roles.includes(c.role))
    .sort((a, b) => b.score - a.score || a.position - b.position)
    .flatMap((c) => table.columns.filter((x) => x.name === c.column));
}

/**
 * A measured table that has siblings no metric reads: other files or sheets with the same columns, one a year or a
 * product. They are not added together, and the report says so. Undefined when nothing was left out.
 */
export function measuredAlone(summary: ProfileSummary, defs: readonly MetricDef[]): string | undefined {
  const used = new Set(defs.map((d) => d.table));
  const shape = (t: ProfiledTable) => t.columns.map((c) => c.name).join("|");
  const table = summary.tables.find((t) => used.has(t.name) && summary.tables.some((o) => !used.has(o.name) && shape(o) === shape(t)));
  return table && `${table.file}${table.sheet ? ` (${table.sheet})` : ""}`;
}
