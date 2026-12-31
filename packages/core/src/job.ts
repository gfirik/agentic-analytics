// One analytics job, end to end (ARCHITECTURE §2): INGEST → PROFILE → METRICS_DRAFT → (AWAIT_CONFIRM) →
// MEASURE → DETECT → DECOMPOSE → INDEX_DOCS → (WEB_CONTEXT) → EXPLAIN → DECIDE → VERIFY → RENDER, in a job folder
// with its own DuckDB file. Inputs are copied into the folder, so a killed job resumes with nothing but the folder:
// completed stages are skipped, the interrupted one is reset and re-run. The model is used only by METRICS_DRAFT
// (optional), EXPLAIN and DECIDE; everything numeric is deterministic code.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type AnalysisSections,
  Budget,
  buildDraft,
  buildEvidence,
  buildFactSheet,
  buildTools,
  codeClaimsOf,
  decide,
  type ExplainResult,
  explainFindings,
  noNumbersHeadline,
  noNumbersInput,
  noNumbersReason,
  type OpenQuestionDraft,
  privateTerms,
  quarantinedSources,
  readExtracts,
  reportSections,
  SMALL_MODEL_INPUT_BUDGET,
  screen,
  screenDocuments,
  screenTables,
  type ToolContext,
  writeHeadline,
} from "@agentic-analytics/agent";
import { analyzeJob, loadAnalysis, readFacts, type StoredInsight } from "@agentic-analytics/analysis";
import { type IngestResult, type InputFile, ingest } from "@agentic-analytics/ingest";
import {
  draftMetrics,
  draftRecord,
  type Grain,
  heldBack,
  loadCatalog,
  measuredAlone,
  notCounted,
  saveMetricDefs,
} from "@agentic-analytics/metrics";
import type { ModelClient } from "@agentic-analytics/models";
import {
  cutoffPeriod,
  type ProfileSummary,
  partialLastMonth,
  periodOf,
  previousMonth,
  profileJob,
  type RoleErrorCode,
  reportSemantics,
} from "@agentic-analytics/profile";
import { renderReportHtml } from "@agentic-analytics/report";
import { type Embedder, indexDocuments, type Reranker } from "@agentic-analytics/retrieval";
import {
  type JobEvent,
  type MetricDef,
  type Recommendation,
  type Report,
  type SameColumnsChoice,
  type VersionChoice,
  validateReport,
} from "@agentic-analytics/schema";
import { sql, tableName, Workspace } from "@agentic-analytics/store";
import { persistChecks, VerifyError, verifyReport } from "@agentic-analytics/verify";
import type { FetchedPage, SearchProvider } from "@agentic-analytics/web";
import { namedByModel } from "./columns.ts";
import { EventBus } from "./events.ts";
import { cleanFileName, MAX_NAME_BYTES } from "./file-name.ts";
import { CONFIRMED_KEY, currentNotDrafted, currentSemantics, DB, filesRead, type MetricsOutput, meta, setMeta } from "./jobmeta.ts";
import { type Logger, silentLogger } from "./log.ts";
import { type RunResult, runPipeline, type StageContext, type StageDef, StagePause } from "./pipeline.ts";
import { doubt } from "./plain.ts";
import { ENGINE_VERSION } from "./version.ts";

export class JobError extends Error {
  constructor(
    readonly code: "NO_INPUT" | "BAD_INPUT" | "INVALID_DRAFT" | "BAD_OPTIONS" | "AWAITING_CONFIRMATION" | "BAD_METRICS" | RoleErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "JobError";
  }
}

export interface JobOptions {
  /** Today's date (ISO) for profiling rules like future dates; stored with the job. */
  readonly today: string;
  readonly currency?: string;
  readonly objective?: string;
  /** Small-model mode (agent-and-verifier §8): halved budgets, ≤ 3 findings, ≤ 2 recommendations, form-filling. */
  readonly smallModel?: boolean;
  /**
   * No model is called: the report has every number, driver and chart, written by code, and no explanations,
   * recommendations or document evidence. For a machine with no model; the person asks for it, a job never falls back to it.
   */
  readonly numbersOnly?: boolean;
  /**
   * The person's answer about files with the same columns (ingestion spec §7a): `add` reads them as one table, `separate`
   * measures one of them and says so. Absent: added when nothing speaks against it, else nothing is measured and the
   * report asks.
   */
  readonly sameColumns?: SameColumnsChoice;
  /** With `add`: which file the person believes where two tell the same days differently. */
  readonly versions?: readonly VersionChoice[];
  /** The web lane (off by default; built in M8). */
  readonly web?: boolean;
  /**
   * Keep drafted metrics as assumptions and go on (default true). When false the job pauses at AWAIT_CONFIRM (unless no table was found, then there is nothing to review) until
   * `confirmJobMetrics` stores the confirmed definitions and roles (metric-layer §3, interfaces §1).
   */
  readonly autoConfirm?: boolean | "when_plain";
  /**
   * Tool calls per job and per finding (default 25 and 8; halved in small-model mode), and small-model mode's input
   * budget for the DECIDE request in estimated tokens (default SMALL_MODEL_INPUT_BUDGET, 6,500; agent-and-verifier §8.1).
   */
  readonly budget?: { readonly total?: number; readonly perFinding?: number; readonly inputTokens?: number };
}

export interface JobDeps {
  readonly model: ModelClient;
  readonly embedder: Embedder;
  readonly reranker?: Reranker;
  readonly log?: Logger;
  readonly engine?: Report["engine"];
  readonly now?: () => Date;
  /** The web lane's search provider (and optionally the page fetcher); used only when the job has `web: true`. */
  readonly web?: { readonly provider: SearchProvider; readonly fetchPage?: (url: string) => Promise<FetchedPage> };
  /** Called with every job event as it is emitted (live views, SSE). */
  readonly onEvent?: (e: JobEvent) => void;
  /**
   * A model that fails (out of quota, down) fails the job, which can be resumed, instead of costing only its own text.
   * For evals: a score must measure the model. Invalid candidate actions still only cost the recommendations.
   */
  readonly strictModel?: boolean;
}

export interface RunJobInput {
  /** The job folder; created if missing. Re-running with the same folder resumes the job. */
  readonly dir: string;
  readonly jobId?: string;
  /** Files for a new job; omitted on resume (they are read back from `<dir>/input`). */
  readonly files?: readonly InputFile[];
  /** Options for a new job; on resume the stored options are used. */
  readonly options?: JobOptions;
}

export interface JobOutcome {
  readonly jobId: string;
  readonly draftPath: string;
  /** The verified report (report.json). */
  readonly reportPath: string;
  /** The rendered report (report.html). */
  readonly htmlPath: string;
  readonly report: Report;
  /** The unverified draft (report.draft.json), as EXPLAIN/DECIDE wrote it. */
  readonly draft: Report;
  readonly run: RunResult;
}

/** Every draft of the job's metrics before validation, with the validation result (accepted, rejected with reasons). */
export const DRAFTED_METRICS = "metrics.drafted.json";

function readInputs(dir: string): InputFile[] {
  const inputDir = join(dir, "input");
  if (!existsSync(inputDir)) return [];
  return readdirSync(inputDir)
    .sort()
    .map((name) => ({ name, bytes: new Uint8Array(readFileSync(join(inputDir, name))) }));
}

/** Whether PROFILE completed, and the job's own settings, which outlive a restart from scratch. */
interface PriorRun {
  readonly profiled: boolean;
  readonly options?: JobOptions;
  readonly jobId?: string;
  /** The event history, so a restart continues its sequence numbers instead of repeating them. */
  readonly events: readonly { seq: number; job_id: string; occurred_at: string; type: string; payload: string | null }[];
}

async function priorRun(path: string): Promise<PriorRun> {
  const ws = await Workspace.open(path);
  try {
    const profiled = await filesRead(ws);
    const options = await meta<JobOptions>(ws, "options");
    const jobId = await meta<string>(ws, "job_id");
    const events = await ws.all<PriorRun["events"][number]>(
      sql`SELECT seq, job_id, occurred_at::VARCHAR AS occurred_at, type, payload::VARCHAR AS payload FROM events ORDER BY seq`,
    );
    return { profiled, ...(options ? { options } : {}), ...(jobId ? { jobId } : {}), events };
  } finally {
    ws.close();
  }
}

/** An empty workspace with the job's id, options and events, put in the old one's place only once it is whole. */
async function startOver(path: string, prior: PriorRun): Promise<void> {
  const fresh = `${path}.new`;
  const drop = (p: string) => {
    rmSync(p, { force: true });
    rmSync(`${p}.wal`, { force: true });
  };
  drop(fresh);
  const ws = await Workspace.open(fresh);
  try {
    if (prior.options) await setMeta(ws, "options", prior.options);
    if (prior.jobId) await setMeta(ws, "job_id", prior.jobId);
    for (const e of prior.events)
      await ws.run(sql`INSERT INTO events VALUES (${e.seq}, ${e.job_id}, ${e.occurred_at}::TIMESTAMP, ${e.type}, ${e.payload}::JSON)`);
    await ws.run(sql`CHECKPOINT`);
  } finally {
    ws.close();
  }
  rmSync(`${path}.wal`, { force: true });
  renameSync(fresh, path);
}

/** Whether the job was given a document or an email. */
async function hasDocuments(ws: Workspace): Promise<boolean> {
  const r = await ws.one<{ n: number }>(sql`SELECT count(*)::INTEGER AS n FROM sources WHERE kind IN ('document', 'email')`);
  return (r?.n ?? 0) > 0;
}

/** The definitions later stages use: the confirmed ones when the job paused for review, else the drafted ones. */
async function metricsOf(ctx: StageContext): Promise<MetricsOutput> {
  const drafted = (await ctx.output<MetricsOutput>("METRICS_DRAFT")) as MetricsOutput;
  const confirmed = await ctx.output<{ defs: MetricDef[] } | null>("AWAIT_CONFIRM");
  return confirmed?.defs ? { ...drafted, defs: confirmed.defs } : drafted;
}

interface MeasureOutput {
  readonly top: string[];
  readonly openQuestions: string[];
  /** The scorecard, concentration and "Analyses not run" sections (M15); absent in a job measured before them. */
  readonly sections?: AnalysisSections;
}

interface ExplainOutputStored extends ExplainResult {
  readonly questions: OpenQuestionDraft[];
  readonly quarantined: string[];
  /** Queries sent to the search provider, as sent (sanitized): the audit trail of what left the machine. */
  readonly webQueries: string[];
  readonly toolCalls: number;
}

export async function runJob(input: RunJobInput, deps: JobDeps): Promise<JobOutcome> {
  const { dir } = input;
  mkdirSync(join(dir, "input"), { recursive: true });
  const path = join(dir, DB);
  // A job that never finished PROFILE has no data worth keeping: start its workspace from scratch. Its options and id
  // are kept, so the resume command printed after the failure still works (the inputs stay in input/).
  const prior = existsSync(path) ? await priorRun(path) : undefined;
  if (prior && !prior.profiled) await startOver(path, prior);
  const ws = await Workspace.open(path);
  try {
    let options = await meta<JobOptions>(ws, "options");
    let jobId = await meta<string>(ws, "job_id");
    if (!options) {
      if (!input.options) throw new JobError("BAD_OPTIONS", "a new job needs options (at least `today`)");
      if (!input.files?.length && !readInputs(dir).length) throw new JobError("NO_INPUT", "a new job needs input files");
      for (const f of input.files ?? []) {
        // Only a clean file name lands in input/ (file-name.ts): every door cleans names already (the job manager with
        // the same rule), but runJob is public API too.
        if (!f.name || cleanFileName(f.name, "") !== f.name)
          throw new JobError(
            "BAD_INPUT",
            `input file name must be a plain file name (no path, no control characters, at most ${MAX_NAME_BYTES} bytes): ${JSON.stringify(f.name)}`,
          );
        writeFileSync(join(dir, "input", f.name), f.bytes);
      }
      options = input.options;
      jobId =
        input.jobId ??
        `job-${(deps.now ?? (() => new Date()))()
          .toISOString()
          .replace(/[-:.TZ]/g, "")
          .slice(0, 14)}`;
      await setMeta(ws, "options", options);
      await setMeta(ws, "job_id", jobId);
    }
    const opts = options;
    const id = jobId as string;
    const log = (deps.log ?? silentLogger).child({ job: id });
    const bus = await EventBus.open(ws, id, deps.now);
    if (deps.onEvent) bus.subscribe(deps.onEvent);
    const small = opts.smallModel === true;
    /** The model the stages may call: none in a numbers-only job. */
    const model = opts.numbersOnly ? undefined : deps.model;
    const total = opts.budget?.total ?? 25;
    const perFinding = opts.budget?.perFinding ?? 8;
    const budget = new Budget(small ? Math.floor(total / 2) : total, small ? Math.floor(perFinding / 2) : perFinding);
    let ingested: IngestResult | undefined;

    const stages: StageDef[] = [
      {
        stage: "INGEST",
        run: async () => {
          ingested = await ingest(readInputs(dir));
          return {
            files: ingested.files.length,
            tables: ingested.tables.length,
            sections: ingested.documents.length,
            issues: ingested.issues.length,
          };
        },
      },
      {
        stage: "PROFILE",
        run: async (ctx) => {
          const summary = await profileJob(ws, ingested ?? (await ingest(readInputs(dir))), {
            today: opts.today,
            ...(opts.sameColumns ? { sameColumns: opts.sameColumns } : {}),
            ...(opts.versions ? { versions: opts.versions } : {}),
          });
          // Tables are screened now, before METRICS_DRAFT shows cell samples to a model (security §3).
          const t = await screenTables(ws);
          if (t.quarantined.length)
            await ctx.bus.emit({
              type: "warning",
              stage: "PROFILE",
              code: "QUARANTINED",
              message: `${t.quarantined.length} table(s) quarantined for text addressed to a model`,
            });
          // A guess is for a person to look at: where nobody will, a column the code can't name stays unnamed.
          return model && opts.autoConfirm !== true
            ? { ...summary, semantics: await namedByModel(ws, model, summary, new Set(t.quarantined), ctx.log) }
            : summary;
        },
      },
      {
        stage: "METRICS_DRAFT",
        reset: async (w) => {
          await w.run(sql`DELETE FROM metric_defs`);
        },
        run: async (ctx) => {
          const summary = (await ctx.output<ProfileSummary>("PROFILE")) as ProfileSummary;
          const catalog = await loadCatalog(ws);
          const draft = await draftMetrics(summary, catalog, {
            ...(opts.currency ? { defaultCurrency: opts.currency } : {}),
            ...(model ? { model } : { noModelReason: "the job runs without a model" }),
            suspicious: screen,
          });
          // Saved before anything can fail on these definitions, so a later failure can be traced to the draft.
          writeFileSync(join(dir, DRAFTED_METRICS), `${JSON.stringify(draftRecord(draft), null, 2)}\n`);
          const grain = summary.grain as Grain;
          const bounds = summary.tables.flatMap((t) => (t.date_first && t.date_last ? [t.date_first, t.date_last] : [])).sort();
          const periods = bounds.map((d) => periodOf(d, grain)).sort();
          // A last month the data stops early in is left out: a part-month compared with whole months reads as a
          // collapse (found on Online Retail II, which ends on 9 December 2011). The report says so as an assumption.
          const partial = partialLastMonth(summary.tables, grain);
          const first = periods[0] ?? "0000";
          const dropLast = partial !== undefined && first < partial;
          const last = dropLast ? previousMonth(partial) : (periods.at(-1) ?? "9999");
          // Rows after today inside today's own period leave that period out too (spec §5, future dates).
          const cut = cutoffPeriod(summary.tables, grain);
          const range = { from: first, to: cut !== undefined && cut < last ? cut : last, grain };
          // --yes semantics (interactive review lands with the CLI in M10): drafts are kept as assumptions.
          const defs = draft.validation.accepted.map((d) => ({ ...d, status: "assumed" as const }));
          await saveMetricDefs(ws, defs, catalog, range);
          ctx.log.info("metrics drafted", { source: draft.source, accepted: defs.length, rejected: draft.validation.rejected.length });
          return {
            defs,
            range,
            periodEnd: bounds.at(-1) ?? opts.today,
            source: draft.source,
            ...(draft.source === "model" ? { modelProposals: draft.proposals } : {}),
            ...(dropLast ? { partialPeriod: partial } : {}),
          } satisfies MetricsOutput;
        },
      },
      {
        stage: "AWAIT_CONFIRM",
        skip: () =>
          opts.autoConfirm === false || opts.autoConfirm === "when_plain" ? undefined : "metrics kept as assumptions (auto-confirm)",
        run: async (ctx) => {
          const confirmed = await meta<MetricDef[]>(ws, CONFIRMED_KEY);
          // No table at all (documents only): no roles and no metrics, so there is nothing to review and a pause would
          // never end. The job goes on to the report that says no table was found.
          const summary = (await ctx.output<ProfileSummary>("PROFILE")) as ProfileSummary;
          if (!confirmed && summary.tables.length === 0 && !heldBack(summary)) {
            ctx.log.info("review skipped", { reason: "no table was found, so there are no roles or metrics to review" });
            return { defs: [], reviewSkipped: "no table was found" };
          }
          const drafted = (await ctx.output<MetricsOutput>("METRICS_DRAFT")) as MetricsOutput;
          if (!confirmed && opts.autoConfirm === "when_plain") {
            const why = await doubt(ws, summary, await currentSemantics(ws), drafted.defs);
            ctx.log.info(why ? "review needed" : "review skipped", { reason: why ?? "the files can be read in only one way" });
            if (!why) return { defs: drafted.defs, reviewSkipped: "the files can be read in only one way" };
          }
          if (!confirmed) {
            await ctx.bus.emit({ type: "awaiting_confirmation", stage: "AWAIT_CONFIRM" });
            throw new StagePause("AWAIT_CONFIRM", "waiting for the metric definitions to be confirmed");
          }
          await ws.run(sql`DELETE FROM metric_defs`);
          await saveMetricDefs(ws, confirmed, await loadCatalog(ws), drafted.range);
          return { defs: confirmed };
        },
      },
      {
        stage: "MEASURE",
        reset: async (w) => {
          await w.run(sql`DELETE FROM insights`);
          await w.run(sql`DELETE FROM decompositions`);
        },
        run: async (ctx) => {
          const m = await metricsOf(ctx);
          // analyzeJob measures, detects and decomposes in one deterministic pass and stores the results; the
          // DETECT and DECOMPOSE stages below checkpoint and report what it stored.
          const r = await analyzeJob(ws, m.defs, await loadCatalog(ws), { ...m.range, notDrafted: await currentNotDrafted(ws) });
          const sections = {
            ...(r.scorecard ? { scorecard: r.scorecard } : {}),
            ...(r.overview ? { overview: r.overview } : {}),
            concentration: r.concentration,
            notRun: r.notRun,
          };
          return { top: r.top, openQuestions: r.openQuestions, sections } satisfies MeasureOutput;
        },
      },
      {
        stage: "DETECT",
        run: async () => {
          const a = await loadAnalysis(ws);
          return { insights: a.insights.length, material: a.insights.filter((i) => i.material).length };
        },
      },
      {
        stage: "DECOMPOSE",
        run: async () => {
          const a = await loadAnalysis(ws);
          return { decompositions: a.decompositions.length };
        },
      },
      {
        stage: "INDEX_DOCS",
        reset: async (w) => {
          await w.run(sql`DELETE FROM quarantine WHERE source_id IN (SELECT id FROM sources WHERE kind IN ('document', 'email'))`);
        },
        run: async (ctx) => {
          // Screen every document and email before any model can read it (security §3); tables were screened
          // after PROFILE.
          const screened = await screenDocuments(ws);
          if (screened.quarantined.length)
            await ctx.bus.emit({
              type: "warning",
              stage: "INDEX_DOCS",
              code: "QUARANTINED",
              message: `${screened.quarantined.length} source(s) quarantined for text addressed to a model`,
            });
          // The index serves the planner's searches only: without a model nothing would read it.
          if (!model) return { quarantined: screened.quarantined, skipped: "the job runs without a model" };
          // The first run of an in-process embedder downloads and loads its model, which can take minutes.
          await ctx.progress(0, "indexing documents (an in-process embedding model, if used, is downloaded on its first use)");
          return { ...(await indexDocuments(ws, deps.embedder)), quarantined: screened.quarantined };
        },
      },
      {
        stage: "WEB_CONTEXT",
        skip: () =>
          !model
            ? "the job runs without a model"
            : !opts.web
              ? "web lane off (enable with --web)"
              : !deps.web
                ? "web lane on, but no search provider is configured"
                : undefined,
        run: async (ctx) => {
          // What must never leave the machine; the planner's web searches are sanitized against it in EXPLAIN.
          const terms = await privateTerms(ws);
          ctx.log.info("web lane ready", {
            provider: deps.web?.provider.id,
            private_names: terms.names.length,
            private_values: terms.values?.length ?? 0,
          });
          return { provider: deps.web?.provider.id, private_names: terms.names.length, private_values: terms.values?.length ?? 0 };
        },
      },
      {
        stage: "EXPLAIN",
        reset: async (w) => {
          await w.run(sql`DELETE FROM extracts`);
          await w.run(sql`DELETE FROM web_results`);
          await w.run(sql`DELETE FROM sources WHERE kind = 'web'`);
          // Quarantine rows EXPLAIN created (extractor flags, web pages); INDEX_DOCS' screen rows stay.
          await w.run(sql`DELETE FROM quarantine WHERE detected_by = 'extractor' OR source_id LIKE 'W%'`);
        },
        run: async (ctx) => {
          const m = await metricsOf(ctx);
          const measured = (await ctx.output<MeasureOutput>("MEASURE")) as MeasureOutput;
          const analysis = await loadAnalysis(ws);
          const catalog = await loadCatalog(ws);
          const factMap = async () => new Map((await readFacts(ws)).map((f) => [f.id, f]));
          const facts = await factMap();
          const quality = await ws.all<{ id: string; kind: string; severity: string }>(
            sql`SELECT id, kind, severity FROM quality_issues ORDER BY id`,
          );
          // Kept in MEASURE's ranking order (analysis-library §6).
          const top = measured.top.map((i) => analysis.insights.find((x) => x.id === i)).filter((x): x is StoredInsight => x !== undefined);
          const sheet = buildFactSheet({
            objective: objectiveText(opts),
            period: m.range,
            defs: m.defs,
            insights: analysis.insights,
            decompositions: analysis.decompositions,
            facts,
            quality,
            only: measured.top,
            ...(measured.sections ? { sections: measured.sections } : {}),
          });
          const toolCtx: ToolContext = {
            ws,
            defs: m.defs,
            catalog,
            range: m.range,
            insights: analysis.insights,
            decompositions: analysis.decompositions,
            ...(model ? { model } : {}),
            embedder: deps.embedder,
            ...(deps.reranker ? { reranker: deps.reranker } : {}),
            ...(opts.web && deps.web
              ? {
                  webLane: {
                    provider: deps.web.provider,
                    ...(deps.web.fetchPage ? { fetchPage: deps.web.fetchPage } : {}),
                    terms: await privateTerms(ws),
                  },
                }
              : {}),
            found: { extracts: [], quarantined: [], questions: [] },
          };
          if (model && opts.web && !deps.web)
            // The job asked for the web lane but this run has no search provider (e.g. resumed without --web).
            await ctx.bus.emit({
              type: "warning",
              stage: "EXPLAIN",
              code: "WEB_UNAVAILABLE",
              message: "the job has web on, but no search provider is configured for this run",
            });
          const tools = buildTools(toolCtx, budget);
          const r = await explainFindings(toolCtx, tools, budget, model, top, analysis.decompositions, sheet, factMap, {
            small,
            ...(!opts.web && !(await hasDocuments(ws)) ? { nothingToRead: true } : {}),
            ...(deps.strictModel ? { strict: true } : {}),
            maxFindings: small ? 3 : 5,
            log: ctx.log,
            onFinding: (done, total) => ctx.progress(Math.round((done / total) * 100), `finding ${done} of ${total} explained`),
          });
          for (const w of r.warnings) await ctx.bus.emit({ type: "warning", stage: "EXPLAIN", ...w });
          return {
            ...r,
            questions: toolCtx.found.questions,
            quarantined: toolCtx.found.quarantined,
            webQueries: toolCtx.found.webQueries ?? [],
            toolCalls: budget.used,
          } satisfies ExplainOutputStored;
        },
      },
      {
        stage: "DECIDE",
        run: async (ctx) => {
          const m = await metricsOf(ctx);
          const measured = (await ctx.output<MeasureOutput>("MEASURE")) as MeasureOutput;
          const ex = (await ctx.output<ExplainOutputStored>("EXPLAIN")) as ExplainOutputStored;
          const analysis = await loadAnalysis(ws);
          const factMap = async () => new Map((await readFacts(ws)).map((f) => [f.id, f]));
          const sheet = buildFactSheet({
            objective: objectiveText(opts),
            period: m.range,
            defs: m.defs,
            insights: analysis.insights,
            decompositions: analysis.decompositions,
            facts: await factMap(),
            quality: [],
            // The sections are EXPLAIN's (§2): DECIDE's request must fit small-model mode's input budget (§8.1).
            only: Object.values(ex.insightOf),
          });
          const d = await decide({
            ws,
            defs: m.defs,
            catalog: await loadCatalog(ws),
            grain: m.range.grain,
            ...(model ? { model } : {}),
            objective: objectiveText(opts),
            findings: ex.findings,
            factsheet: sheet,
            facts: factMap,
            extracts: await readExtracts(ws),
            periodEnd: m.periodEnd,
            maxRecommendations: small ? 2 : 5,
            ...(deps.strictModel ? { strict: true } : {}),
            // Small-model mode fits the whole request into free tiers' input-token limits (agent-and-verifier §8.1).
            ...(small ? { maxInputTokens: opts.budget?.inputTokens ?? SMALL_MODEL_INPUT_BUDGET } : {}),
          });
          if (d.request?.steps.length)
            ctx.log.info("decide request trimmed to the input budget", {
              estimate: d.request.estimate,
              untrimmed: d.request.untrimmed,
              steps: d.request.steps,
            });
          // No metric was computed: the report says so, from what the job knows, instead of an all-clear.
          const profile = (await ctx.output<ProfileSummary>("PROFILE")) as ProfileSummary;
          const read = new Set(m.defs.map((x) => x.table));
          // A held-back group that a person's own definitions read has its answer.
          const fileGroups = (profile.file_groups ?? []).filter(
            (g) => g.decision === "added" || !g.files.some((f) => read.has(tableName(f.table_id))),
          );
          const counts = {
            ...(await noNumbersInput(ws, (await factMap()).values())),
            filesNotAdded: fileGroups.some((g) => g.decision === "asked"),
          };
          const noNumbers = noNumbersReason(counts);
          const headline = noNumbers
            ? noNumbersHeadline(noNumbers, counts.filesNotRead > 0)
            : await writeHeadline(model, ex.findings, small, {
                ...(deps.strictModel ? { strict: true } : {}),
                onePeriod: m.range.from === m.range.to,
                onFail: async (code) => {
                  await ctx.bus.emit({
                    type: "warning",
                    stage: "DECIDE",
                    code: "HEADLINE_FAILED",
                    message: `the model could not write the headline (${code}); the first finding's title is used`,
                  });
                },
              });
          // The roles as they stand after the confirm step (the person's edits), else PROFILE's proposals.
          const semantics = await currentSemantics(ws);
          const alone = measuredAlone(profile, m.defs);
          const report = await buildDraft(ws, {
            jobId: id,
            generatedAt: (deps.now ?? (() => new Date()))().toISOString(),
            // A report names only the models that could have written it.
            engine: { version: ENGINE_VERSION, models: [], ...deps.engine, ...(model ? {} : { models: [] }) },
            period: m.range,
            objective: { text: objectiveText(opts), source: opts.objective ? "user" : "default" },
            defs: m.defs,
            headline,
            ...(noNumbers ? { noNumbers } : {}),
            findings: ex.findings,
            recommendations: d.recommendations as Recommendation[],
            ...(d.note && !noNumbers ? { recommendationsNote: d.note } : {}),
            analysisQuestions: measured.openQuestions,
            askedQuestions: ex.questions,
            quarantined: await quarantinedSources(ws),
            dropped: [...ex.dropped, ...d.dropped],
            downgraded: ex.downgraded,
            facts: await factMap(),
            codeClaims: codeClaimsOf(ex.insightOf, analysis.insights, analysis.decompositions, m.defs, await factMap()),
            ...(m.partialPeriod ? { partialPeriod: m.partialPeriod } : {}),
            ...(alone ? { measuredAlone: alone } : {}),
            notCounted: noNumbers ? [] : notCounted(profile, m.defs),
            ...(fileGroups.length ? { fileGroups } : {}),
            ...(profile.read_as ? { readAs: profile.read_as } : {}),
            ...(!model && (await hasDocuments(ws)) ? { documentsNotRead: true } : {}),
            ...(semantics ? { semantics: await reportSemantics(ws, semantics) } : {}),
            ...(measured.sections ? { sections: reportSections(measured.sections, ex.insightOf) } : {}),
          });
          const v = validateReport(report);
          if (!v.ok)
            throw new JobError(
              "INVALID_DRAFT",
              `the draft report breaks the schema: ${v.issues
                .slice(0, 5)
                .map((i) => `${i.path} ${i.message}`)
                .join("; ")}`,
              v.issues,
            );
          writeFileSync(join(dir, "report.draft.json"), `${JSON.stringify(report, null, 2)}\n`);
          return { findings: report.findings.length, recommendations: report.recommendations.length, facts: report.facts.length };
        },
      },
      {
        stage: "VERIFY",
        run: async (ctx) => {
          const m = await metricsOf(ctx);
          const draft = JSON.parse(readFileSync(join(dir, "report.draft.json"), "utf8")) as Report;
          // Outputs of an earlier attempt must not outlive this one.
          rmSync(join(dir, "report.json"), { force: true });
          rmSync(join(dir, "report.html"), { force: true });
          rmSync(join(dir, "diagnostics.json"), { force: true });
          try {
            const r = await verifyReport(draft, {
              ws,
              defs: m.defs,
              catalog: await loadCatalog(ws),
              grain: m.range.grain,
              periodEnd: m.periodEnd,
              ...(model ? { judge: model } : {}),
              ...(deps.strictModel ? { strict: true } : {}),
            });
            if (r.unjudged)
              await ctx.bus.emit({
                type: "warning",
                stage: "VERIFY",
                code: "JUDGE_UNAVAILABLE",
                message: `${r.unjudged} sentence(s) could not be checked against their source and were replaced by the quotation; run the job again`,
              });
            await persistChecks(ws, r.checks);
            // Excerpts of what the shipped claims and facts cite, so the HTML report can show them offline.
            const evidence = await buildEvidence(ws, r.report);
            const verified: Report = evidence.length ? { ...r.report, evidence } : r.report;
            const valid = validateReport(verified);
            if (!valid.ok)
              throw new JobError(
                "INVALID_DRAFT",
                `the verified report breaks the schema: ${valid.issues[0]?.path} ${valid.issues[0]?.message}`,
                valid.issues,
              );
            writeFileSync(join(dir, "report.json"), `${JSON.stringify(verified, null, 2)}\n`);
            const v = r.report.verification;
            return {
              numbers_checked: v.numbers_checked,
              rederived: v.rederived_metrics,
              dropped: v.claims_dropped.length,
              downgraded: v.claims_downgraded.length,
            };
          } catch (err) {
            // V2/V3 mismatches are engine bugs (§7): nothing ships; the evidence goes to a diagnostic bundle.
            if (err instanceof VerifyError)
              writeFileSync(
                join(dir, "diagnostics.json"),
                `${JSON.stringify({ code: err.code, message: err.message, detail: err.diagnostic }, null, 2)}\n`,
              );
            throw err;
          }
        },
      },
      {
        stage: "RENDER",
        run: async () => {
          const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8")) as Report;
          const html = renderReportHtml(report);
          writeFileSync(join(dir, "report.html"), html);
          return { bytes: html.length };
        },
      },
    ];

    let run: RunResult;
    try {
      run = await runPipeline(ws, bus, log, stages);
    } catch (err) {
      if (err instanceof StagePause)
        throw new JobError("AWAITING_CONFIRMATION", `job ${id} is waiting for its metric definitions to be confirmed`, { jobId: id });
      throw err;
    }
    const reportPath = join(dir, "report.json");
    const htmlPath = join(dir, "report.html");
    await bus.emit({ type: "done", report_path: reportPath });
    const report = JSON.parse(readFileSync(reportPath, "utf8")) as Report;
    const draft = JSON.parse(readFileSync(join(dir, "report.draft.json"), "utf8")) as Report;
    return { jobId: id, draftPath: join(dir, "report.draft.json"), reportPath, htmlPath, report, draft, run };
  } finally {
    ws.close();
  }
}

function objectiveText(o: JobOptions): string {
  return o.objective ?? "Grow profit: find what changed, why, and what to do next.";
}
