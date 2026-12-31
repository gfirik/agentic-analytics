// Report v1: the product's contract (docs/specs/report-schema.md). Fields may be added within v1,
// never removed or renamed.
import { z } from "zod";
import { Grain, MetricDef, MetricScale, MetricUnit } from "./metric.ts";

export const REPORT_SCHEMA_ID = "agentic-analytics.report/v1";

const id = z.string().min(1);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "ISO date YYYY-MM-DD");
const isoDateTime = z.iso.datetime({ offset: true });
const periodBound = z.string().regex(/^\d{4}(-\d{2}(-\d{2})?)?$/, "ISO date, month (YYYY-MM) or year");
const level = z.enum(["high", "medium", "low"]);

// §2 Provenance
export const TableLocator = z.object({
  sheet: z.string().optional(),
  range: z.string().regex(/^[A-Z]+\d+(:[A-Z]+\d+)?$/, "A1 range, e.g. A3:F120"),
  table_id: id,
});
export const DocLocator = z.object({
  page: z.number().int().positive().optional(),
  section: z.string().optional(),
  char_start: z.number().int().nonnegative(),
  char_end: z.number().int().nonnegative(),
});
export const WebLocator = z.object({ url: z.url(), title: z.string(), fetched_at: isoDateTime });

export const Source = z
  .object({
    id,
    file: z.string(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    kind: z.enum(["table", "document", "email", "web"]),
    external: z.boolean(),
    locator: z.union([TableLocator, DocLocator, WebLocator]),
  })
  .refine((s) => s.external === (s.kind === "web"), { message: "external is true only for web sources", path: ["external"] });

export const Citation = z.object({
  source_id: id,
  rows: z.array(z.number().int().positive()).optional(),
  cells: z.array(z.string().regex(/^[A-Z]+\d+$/)).optional(),
  quote: z.string().max(300).optional(),
});

// §3 Facts
export const FactUnit = MetricUnit;
export const Computation = z.object({
  kind: z.enum(["sql", "function"]),
  sql: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  fn: z.string().optional(),
  inputs: z.array(id).optional(),
});
export const Fact = z
  .object({
    id: z.string().regex(/^N\d+$/),
    label: z.string(),
    value: z.number(),
    unit: FactUnit,
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    scale: MetricScale.optional(),
    metric_id: z.string().optional(),
    computation: Computation,
    citations: z.array(Citation),
    verified: z.boolean(),
  })
  .refine((f) => (f.computation.kind === "sql" ? !!f.computation.sql : !!f.computation.fn), {
    message: "sql computations need `sql`, function computations need `fn`",
    path: ["computation"],
  });

// §4 Claims, findings, recommendations
export const CausalGrade = z.enum(["observed", "correlated", "document_supported", "intervention_supported"]);
export const Claim = z.object({
  text: z.string(),
  facts: z.array(id),
  citations: z.array(Citation),
  causal_grade: CausalGrade.optional(),
  verified: z.boolean(),
});

export const FindingType = z.enum([
  "regression",
  "improvement",
  "anomaly",
  "trend_break",
  "concentration_risk",
  "data_quality",
  "benchmark_gap",
]);
/** A chart's points: each is a period and the fact measured there, oldest first (report-schema §5c). */
export const FactSeries = z.array(z.object({ period: z.string(), fact: id }));

export const Finding = z.object({
  id: z.string().regex(/^F\d+$/),
  type: FindingType,
  severity: level,
  title: z.string(),
  claims: z.array(Claim).min(1),
  drivers: z.array(z.object({ label: z.string(), fact: id, share_of_change: id })).optional(),
  // Additive (report-schema §5c): what the finding's charts draw. `drivers_total` is the whole change the drivers split.
  drivers_total: id.optional(),
  series: FactSeries.optional(),
  method: z.string(),
  confidence: level,
  confidence_reasons: z.array(z.string()),
  assumptions: z.array(id),
});

export const Recommendation = z.object({
  id: z.string().regex(/^R\d+$/),
  action: z.string(),
  because: z.array(id).min(1),
  rationale: z.array(Claim),
  impact: z.object({ metric_id: z.string(), low: id, high: id, horizon: z.string(), method: z.string(), inputs: z.array(id) }),
  confidence: level,
  effort: level,
  risk: z.string(),
  check: z.object({ metric_id: z.string(), comparator: z.enum([">=", "<=", "between"]), threshold: id, by: isoDate }),
  not_advised: z.string().optional(),
});

export const OpenQuestion = z.object({ id, question: z.string(), why_it_matters: z.string(), would_change: z.array(id) });
/** The engine's fixed caveats (report-schema §3): amounts are nominal; a December-vs-November change is probably seasonal. */
export const ASSUMPTION_CAVEATS = ["nominal", "seasonal"] as const;
export type AssumptionCaveat = (typeof ASSUMPTION_CAVEATS)[number];
export const Assumption = z.object({ id, text: z.string(), affects: z.array(id), caveat: z.enum(ASSUMPTION_CAVEATS).optional() });
/** The note of a last month that the files do not finish. The report finds it by this text and says it at the top too. */
export const PARTIAL_PERIOD_NOTE =
  "The file stops before the end of its last month, so that month is left out: a part of a month would look like a fall.";
/** Data-quality kinds that mean a whole file was not read (ingestion spec §1): the report words them, and the plain-text
 * summaries list them under "Files not read". */
export const FILE_NOT_READ_KINDS: ReadonlySet<string> = new Set([
  "archive_rejected",
  "unsupported_type",
  "unreadable_file",
  "password_protected",
  "too_large",
  "too_many_files",
]);
/** Why a job read no numbers at all (report-schema §1, `summary.no_numbers`). */
export const NO_NUMBERS_REASONS = [
  "files_rejected",
  "no_table",
  "headers_not_recognised",
  "no_dates",
  "all_dates_future",
  "files_not_added",
] as const;
/** Why a report with findings has no recommendations (report-schema §1, `recommendations_note`). */
export const RECOMMENDATIONS_NOTES = ["step_failed", "none_passed", "no_model"] as const;
export type RecommendationsNote = (typeof RECOMMENDATIONS_NOTES)[number];
export const QualityIssue = z.object({ id, kind: z.string(), severity: level, description: z.string(), citations: z.array(Citation) });

// §5 Verification
export const VerificationSummary = z.object({
  numbers_checked: z.number().int().nonnegative(),
  numbers_mismatched: z.number().int().nonnegative(),
  rederived_metrics: z.number().int().nonnegative(),
  rederivation_mismatches: z.number().int().nonnegative(),
  definition_violations: z.number().int().nonnegative(),
  citations_checked: z.number().int().nonnegative(),
  citations_unsupported: z.number().int().nonnegative(),
  claims_dropped: z.array(z.object({ claim: z.string(), reason: z.string() })),
  claims_downgraded: z.array(z.object({ claim: z.string(), from: z.string(), to: z.string(), reason: z.string() })),
});

// Metric definitions actually used (metric-layer.md §1), plus the compiled SQL and the plain-language
// rendering the user confirmed, so the report explains every metric on its own.
export const ReportMetric = MetricDef.and(z.object({ plain: z.string(), sql: z.string() }));

// Additive v1 field (decision M1): excerpts of the cited sources, so the self-contained HTML can show
// cited rows and passages offline. Values are copied from the sources, never computed.
export const TableExcerpt = z.object({
  source_id: id,
  kind: z.literal("table"),
  // A column built from several sheet columns (months across the sheet) has no letter of its own.
  columns: z.array(
    z.object({
      letter: z
        .string()
        .regex(/^[A-Z]+$/)
        .optional(),
      name: z.string(),
    }),
  ),
  rows: z.array(z.object({ row: z.number().int().positive(), cells: z.array(z.union([z.string(), z.number(), z.null()])) })),
});
export const TextExcerpt = z.object({
  source_id: id,
  kind: z.literal("text"),
  page: z.number().int().positive().optional(),
  section: z.string().optional(),
  char_start: z.number().int().nonnegative(),
  text: z.string(),
});
export const Evidence = z.discriminatedUnion("kind", [TableExcerpt, TextExcerpt]);

// §5b Business semantics (M15, additive): column roles, table kinds and the business model (docs/specs/semantics.md).
// The role vocabulary is the spec's §1 table, in order; packages/profile checks this list against its own and the spec's.
export const COLUMN_ROLES = [
  "transaction_date",
  "issue_date",
  "due_date",
  "paid_date",
  "period",
  "snapshot_date",
  "order_id",
  "invoice_id",
  "line_id",
  "customer_id",
  "product_id",
  "supplier_id",
  "customer",
  "product",
  "product_group",
  "channel",
  "location",
  "supplier",
  "salesperson",
  "dimension",
  "amount",
  "quantity",
  "unit_price",
  "unit_cost",
  "cost_amount",
  "discount",
  "tax",
  "refund_amount",
  "paid_amount",
  "balance",
  "stock_on_hand",
  "count",
  "measure",
  "status",
  "currency",
  "description",
  "none",
] as const;
export const Role = z.enum(COLUMN_ROLES);
// `none` is a role in the vocabulary, but a column with no role is left out of the report.
export const ReportRole = Role.exclude(["none"]);
export const RoleEvidence = z.object({
  kind: z.enum(["name", "type", "pattern", "identity", "tie_break", "user"]),
  text: z.string(),
  fact: id.optional(),
});
export const ColumnRole = z.object({
  table_id: id,
  column: z.string(),
  role: ReportRole,
  status: z.enum(["confirmed", "assumed"]),
  source: z.enum(["detector", "model", "user"]),
  evidence: z.array(RoleEvidence),
  assumption: id.optional(),
});
export const TABLE_KINDS = [
  "sales_lines",
  "invoices",
  "bills",
  "inventory_snapshot",
  "bank_cash",
  "budget_plan",
  "period_summary",
  "other",
] as const;
export const TableKind = z.object({ table_id: id, kind: z.enum(TABLE_KINDS), evidence: z.array(z.string()) });
export const BusinessModel = z.object({
  model: z.enum(["retail", "wholesale", "subscription", "services", "unknown"]),
  status: z.enum(["confirmed", "assumed"]),
  assumption: id,
  signals: z.array(z.object({ text: z.string(), fact: id.optional() })),
});

// §5b Analyses not run (analysis-library §13): no numbers, so the free-numeral rule applies to `reason`.
export const NOT_RUN_REASONS = [
  "no_cost_role",
  "no_quantity_role",
  "no_price_role",
  "no_item_dimension",
  "no_variable_cost",
  "no_dimension",
  "too_few_periods",
  "grain_not_comparable",
  "no_order_id",
  "no_customer_role",
  "no_refund_role",
  "no_discount_role",
  "no_status_role",
  "no_history",
  "no_amount_role",
] as const;
export const NotRunReason = z.enum(NOT_RUN_REASONS);
export const NotRun = z.object({ analysis: id, reason_code: NotRunReason, reason: z.string().min(1), needs: z.array(z.string()) });

// §5b Scorecard (analysis-library §12): every cell is a fact id; `material` is a flag V2 recomputes from its facts.
const NotApplicable = z.object({ na: NotRunReason });
export const ScorecardRow = z.object({
  metric_id: id,
  value: id,
  vs_base: z.union([
    z.object({
      method: z.enum(["previous_period", "trailing_mean_3"]),
      periods: z.array(z.string()).min(1),
      change: id,
      change_pct: id.optional(),
    }),
    NotApplicable,
  ]),
  yoy: z.union([z.object({ period: z.string(), change: id, change_pct: id.optional() }), NotApplicable]),
  material: z.boolean().nullable(),
  materiality_inputs: z.object({ band: id.optional(), mean: id }).optional(),
  // Additive (report-schema §5c): the points behind the row, for its chart.
  series: FactSeries.optional(),
});
export const Scorecard = z.object({ period: z.string(), rows: z.array(ScorecardRow) });

// §5d Overview (analysis-library §12a): the total, the largest movers and the customers to call; every number is a fact id.
export const Overview = z.object({
  metric_id: id,
  period: z.string(),
  /** The period the movers are compared with. Without one, `by` lists the largest of the period and has no changes. */
  base: z.string().optional(),
  /** The metric over every period of the report. */
  total: id.optional(),
  /** Periods between the first and the last with no sale in the files: a missing file, or a month without sales. */
  gaps: z.array(z.string()).optional(),
  /** Files with sales of their own that no figure here holds, with their first and last period. */
  not_counted: z.array(z.object({ file: z.string(), first: z.string(), last: z.string() })).optional(),
  /** What each file adds to the total, when the table is made of several; `first` and `last` period with a sale. */
  files: z.array(z.object({ source_id: id, total: id, first: z.string().optional(), last: z.string().optional() })).optional(),
  by: z.array(
    z.object({
      dimension: z.string(),
      column: z.string(),
      members: z.array(z.object({ name: z.string(), before: id.optional(), after: id, change: id.optional() })),
    }),
  ),
  call: z.array(
    z.object({
      name: z.string(),
      /** `stopped`: nothing bought for longer than ever before; `less`: under half of the usual amount. */
      reason: z.enum(["stopped", "less"]),
      last: z.string(),
      now: id,
      usual: id,
    }),
  ),
});

// §5b Concentration (analysis-library §11): one entry per (metric, dimension); every number is a fact id.
export const Concentration = z.object({
  metric_id: id,
  dimension: z.string(),
  column: z.string(),
  pareto: z.array(
    z.object({
      window: z.enum(["ttm", "ttm_prev"]),
      from: z.string(),
      to: z.string(),
      classes: z.array(z.object({ class: z.enum(["A", "B", "C"]), count: id, value: id, share: id })),
      members: id,
      /** The largest members by name, largest first (at most five; the trailing year only). */
      largest: z.array(z.object({ name: z.string(), value: id, share: id })).optional(),
      nonpositive_count: id.optional(),
      nonpositive_value: id.optional(),
      unkeyed_value: id.optional(),
    }),
  ),
  shares: z.array(
    z.object({ period: z.string(), top1: id.optional(), top3: id.optional(), top5: id.optional(), top10: id.optional(), hhi: id }),
  ),
  trend: z.object({ hhi_slope: id, hhi_p: id, top1_slope: id.optional(), top1_p: id.optional() }).optional(),
  dependence: z
    .string()
    .regex(/^F\d+$/)
    .optional(),
});

export const ModelRole = z.enum(["planner", "extractor", "judge", "embedder", "reranker"]);

export const Report = z.object({
  schema: z.literal(REPORT_SCHEMA_ID),
  job_id: id,
  generated_at: isoDateTime,
  engine: z.object({
    version: z.string(),
    models: z.array(z.object({ role: ModelRole, provider: z.string(), model: z.string() })),
  }),
  period: z.object({ from: periodBound, to: periodBound, grain: Grain }),
  objective: z.object({ text: z.string(), source: z.enum(["user", "default"]) }),
  sources: z.array(Source),
  metrics: z.array(ReportMetric),
  assumptions: z.array(Assumption),
  data_quality: z.array(QualityIssue),
  summary: z.object({ headline: z.string(), bullets: z.array(Claim).max(5), no_numbers: z.enum(NO_NUMBERS_REASONS).optional() }),
  findings: z.array(Finding),
  recommendations: z.array(Recommendation),
  // Additive (pre-tag 3): set by code when findings exist but no recommendation shipped.
  recommendations_note: z.enum(RECOMMENDATIONS_NOTES).optional(),
  open_questions: z.array(OpenQuestion),
  facts: z.array(Fact),
  verification: VerificationSummary,
  evidence: z.array(Evidence).optional(),
  // Additive in M15 (report-schema §5b): optional, so every earlier v1 report stays valid.
  roles: z.array(ColumnRole).optional(),
  table_kinds: z.array(TableKind).optional(),
  business_model: BusinessModel.optional(),
  scorecard: Scorecard.optional(),
  overview: Overview.optional(),
  concentration: z.array(Concentration).optional(),
  analyses_not_run: z.array(NotRun).optional(),
});

export type Report = z.infer<typeof Report>;
export type Source = z.infer<typeof Source>;
export type Citation = z.infer<typeof Citation>;
export type Fact = z.infer<typeof Fact>;
export type Claim = z.infer<typeof Claim>;
export type FactSeries = z.infer<typeof FactSeries>;
export type Finding = z.infer<typeof Finding>;
export type Recommendation = z.infer<typeof Recommendation>;
export type ReportMetric = z.infer<typeof ReportMetric>;
export type Evidence = z.infer<typeof Evidence>;
export type TableExcerpt = z.infer<typeof TableExcerpt>;
export type TextExcerpt = z.infer<typeof TextExcerpt>;
export type VerificationSummary = z.infer<typeof VerificationSummary>;
export type QualityIssue = z.infer<typeof QualityIssue>;
export type OpenQuestion = z.infer<typeof OpenQuestion>;
export type Assumption = z.infer<typeof Assumption>;
export type ColumnRole = z.infer<typeof ColumnRole>;
export type TableKind = z.infer<typeof TableKind>;
export type BusinessModel = z.infer<typeof BusinessModel>;
export type RoleEvidence = z.infer<typeof RoleEvidence>;
export type NotRun = z.infer<typeof NotRun>;
export type NotRunReason = z.infer<typeof NotRunReason>;
export type Scorecard = z.infer<typeof Scorecard>;
export type ScorecardRow = z.infer<typeof ScorecardRow>;
export type Overview = z.infer<typeof Overview>;
export type Concentration = z.infer<typeof Concentration>;
