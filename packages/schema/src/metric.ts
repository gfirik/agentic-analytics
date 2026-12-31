// Metric YAML (docs/specs/metric-layer.md §1), compatible with Apache Ossie metric concepts.
import { z } from "zod";
import { CURRENCY_CODE } from "./job-options.ts";
import { SAME_COLUMNS } from "./stages.ts";

const ident = z.string().regex(/^[a-z][a-z0-9_]*$/, "snake_case identifier");

export const MetricType = z.enum(["sum", "count", "count_distinct", "avg", "ratio", "derived"]);
export const MetricUnit = z.enum(["currency", "percent", "count", "ratio", "days", "other"]);
/** The scale a money column's header states ("value_thousand_uzs"): values stay as in the file, the display names the scale. */
export const MetricScale = z.enum(["thousand", "million", "billion"]);
export type MetricScale = z.infer<typeof MetricScale>;
export const Grain = z.enum(["day", "week", "month", "quarter", "year"]);
export type Grain = z.infer<typeof Grain>;

/** One side of a ratio: an inline aggregate over a table, or a reference to another metric. */
export const RatioTerm = z.union([
  z.object({ table: z.string(), expression: z.string(), filters: z.array(z.string()).optional() }).strict(),
  z.object({ metric: ident }).strict(),
]);
export type RatioTerm = z.infer<typeof RatioTerm>;

export const MetricDef = z
  .object({
    id: ident,
    label: z.string(),
    description: z.string().optional(),
    type: MetricType,
    table: z.string().optional(),
    expression: z.string().optional(),
    filters: z.array(z.string()).optional(),
    numerator: RatioTerm.optional(),
    denominator: RatioTerm.optional(),
    time_column: z.string().optional(),
    unit: MetricUnit,
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    scale: MetricScale.optional(),
    dimensions: z.array(z.string()).optional(),
    /**
     * `count_distinct` only (analysis-library §8.1): count only the values (customers) whose first line in the table
     * falls in the period (`new`) or falls before it (`returning`). The table's first period has no history, so it
     * is left out.
     */
    cohort: z.enum(["new", "returning"]).optional(),
    status: z.enum(["confirmed", "assumed"]),
  })
  .superRefine((m, ctx) => {
    if (m.type === "ratio") {
      if (!m.numerator || !m.denominator) ctx.addIssue({ code: "custom", message: "ratio metrics need numerator and denominator" });
    } else if (m.type === "derived") {
      if (!m.expression) ctx.addIssue({ code: "custom", message: "derived metrics need an expression over other metrics" });
    } else {
      if (!m.table) ctx.addIssue({ code: "custom", message: `${m.type} metrics need a table`, path: ["table"] });
      if (m.type !== "count" && !m.expression)
        ctx.addIssue({ code: "custom", message: `${m.type} metrics need an expression`, path: ["expression"] });
    }
    if (m.cohort && m.type !== "count_distinct")
      ctx.addIssue({ code: "custom", message: "a cohort applies to count_distinct metrics only", path: ["cohort"] });
    if (m.unit === "currency" && !m.currency)
      ctx.addIssue({ code: "custom", message: "currency metrics need an ISO 4217 currency", path: ["currency"] });
  });

/**
 * A column role in a metrics file (metric-layer §1, semantics §5). `role` is a plain string here: whether it is in the
 * vocabulary is checked by the door that receives it, which refuses with the typed `UNKNOWN_ROLE`. On input, every
 * entry posted is confirmed; `status` is written for the reader and the saved file.
 */
export const RoleEntry = z.object({
  table: z.string(),
  column: z.string(),
  role: z.string(),
  status: z.enum(["confirmed", "assumed"]).optional(),
});
export type RoleEntry = z.infer<typeof RoleEntry>;

export const BusinessModelEntry = z.object({ model: z.string(), status: z.enum(["confirmed", "assumed"]).optional() });
export type BusinessModelEntry = z.infer<typeof BusinessModelEntry>;

export const MetricFile = z.object({
  version: z.literal(1),
  grain: Grain,
  timezone: z.string().optional(),
  objective: z.string().optional(),
  entities: z.array(z.object({ id: ident, source: z.string() })).optional(),
  metrics: z.array(MetricDef),
  // Additive in M15 (metric-layer §1): a file without them still loads.
  roles: z.array(RoleEntry).optional(),
  business_model: BusinessModelEntry.optional(),
});

const TableId = z.string().regex(/^T\d+$/);
/** Two files that tell the same days differently, and which of them to use: one, or both when they are different sales. */
export const VersionChoice = z.object({ files: z.tuple([TableId, TableId]), use: z.array(TableId).min(1).max(2) });
export type VersionChoice = z.infer<typeof VersionChoice>;

/** The body of a confirmation (interfaces §1): `metrics` may be left out to revise only the roles (then `grain` too). */
export const ConfirmFile = MetricFile.extend({
  grain: Grain.optional(),
  metrics: z.array(MetricDef).optional(),
  /** The currency of amounts that name none: the metrics are drafted again with it. */
  currency: z.string().regex(CURRENCY_CODE).optional(),
  /** The answer about files with the same columns (ingestion spec §7a): the files are read again with it. */
  same_columns: z.enum(SAME_COLUMNS).optional(),
  /** With `same_columns: add`: for each two files that tell the same days differently, the one to use, or both. */
  versions: z.array(VersionChoice).optional(),
});
export type ConfirmFile = z.infer<typeof ConfirmFile>;

export type MetricDef = z.infer<typeof MetricDef>;
export type MetricFile = z.infer<typeof MetricFile>;
