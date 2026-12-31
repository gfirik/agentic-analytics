// What the confirm screen shows (interfaces §1 `GET /v1/jobs/{id}/metrics`, semantics §5): the drafted metrics in plain
// words, and the column roles with their evidence, the table kinds and the business model, on one screen. The same
// shape serves the HTTP API, the CLI, MCP and the viewer, so no door builds its own view.
import { z } from "zod";
import { NOT_ADDED_REASONS } from "./stages.ts";

export const RoleView = z.object({
  /** The table's name as metrics use it (`t_t1`). */
  table: z.string(),
  table_id: z.string(),
  column: z.string(),
  /** The header as written in the file. Untrusted text: shown to the person, never to the planner. */
  label: z.string(),
  role: z.string(),
  status: z.enum(["confirmed", "assumed"]),
  source: z.enum(["detector", "model", "user"]),
  /** Readable evidence lines; an identity's rate is filled in from its SQL fact. */
  evidence: z.array(z.string()),
});
export type RoleView = z.infer<typeof RoleView>;

/** A column a person may choose, as its header is written, with a few of its values or its total to recognise it by. */
export const CheckChoice = z.object({
  column: z.string(),
  label: z.string(),
  total: z.number().optional(),
  examples: z.array(z.string()),
  /** Named by the AI model, not by the code: it may be wrong, and the page says so. */
  suggested: z.boolean().optional(),
});
export type CheckChoice = z.infer<typeof CheckChoice>;

const CheckFile = z.object({
  file: z.string(),
  sheet: z.string().optional(),
  rows: z.number().int(),
  first: z.string(),
  last: z.string(),
  total: z.number().optional(),
});

/** What a person checks before the analysis, in their own terms (interfaces §5). Every number is counted by code. */
export const CheckView = z.object({
  /** The table the report is built on; absent while `may_not_add` waits for an answer. */
  table: z.string().optional(),
  files: z.array(CheckFile),
  /** Files with sales of their own that the report would not count: their columns are not the same. */
  not_counted: z.array(CheckFile).optional(),
  /** Rows marked as returned or cancelled are not in the totals. */
  without_returns: z.boolean().optional(),
  /** Files with the same columns that may not be one table, and why (ingestion spec §7a): answered with `same_columns`. */
  may_not_add: z.array(z.enum(NOT_ADDED_REASONS)).optional(),
  /** False when adding them is impossible: a column holds numbers in one and words in another. */
  can_add: z.boolean().optional(),
  /** `may_not_add: versions`: the same days in two files, each with its rows and total within them; answered with `versions`. */
  versions: z
    .array(
      z.object({
        from: z.string(),
        to: z.string(),
        files: z.array(
          z.object({
            table_id: z.string(),
            file: z.string(),
            sheet: z.string().optional(),
            rows: z.number(),
            total: z.number().optional(),
          }),
        ),
      }),
    )
    .optional(),
  date: CheckChoice.optional(),
  amount: CheckChoice.optional(),
  /** No amount column: the money is quantity × unit price. */
  price_times_quantity: z.boolean(),
  price_times_quantity_total: z.number().optional(),
  /** Absent: nothing in the file says it. */
  currency: z.string().optional(),
  /** The file itself says the currency, so there is nothing to ask. */
  currency_in_file: z.boolean(),
  /** Rows in another currency than the money column's: not counted, and never converted. */
  other_currencies: z.array(z.object({ code: z.string(), rows: z.number().int(), total: z.number() })).optional(),
  customer: CheckChoice.optional(),
  product: CheckChoice.optional(),
  /** The table's columns by what they can be. */
  dates: z.array(CheckChoice),
  numbers: z.array(CheckChoice),
  words: z.array(CheckChoice),
});
export type CheckView = z.infer<typeof CheckView>;

export const ConfirmView = z.object({
  /** The questions a person answers; everything below is the same in the engine's terms. Holds values from the file. */
  check: CheckView.optional(),
  /** Metrics and roles as an editable YAML file (metric-layer §1): what an API client edits and posts back. */
  yaml: z.string(),
  /** The same metrics without the `roles:` and `business_model:` blocks, for a screen that edits roles in its own controls. */
  metrics_yaml: z.string(),
  metrics: z.array(z.object({ id: z.string(), status: z.string(), text: z.string() })),
  roles: z.array(RoleView),
  /** Columns the detector gave no role: any vocabulary role may be set on them. */
  columns_without_role: z.array(z.object({ table: z.string(), column: z.string(), label: z.string() })),
  table_kinds: z.array(z.object({ table: z.string(), table_id: z.string(), kind: z.string(), evidence: z.array(z.string()) })),
  business_model: z.object({ model: z.string(), status: z.enum(["confirmed", "assumed"]), signals: z.array(z.string()) }),
  /** The role vocabulary and the business models a person may choose (semantics §1, §4). */
  vocabulary: z.array(z.string()),
  business_models: z.array(z.string()),
});
export type ConfirmView = z.infer<typeof ConfirmView>;
