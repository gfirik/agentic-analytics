// MEASURE → DETECT → DECOMPOSE (ARCHITECTURE §2; docs/specs/analysis-library.md §1–6). Reads every metric
// through the metric compiler (SQL in DuckDB), runs the templates and decomposers, ranks the findings and
// records every number as a fact with its computation and citations (AGENTS.md §2.1–2.2).
import type { Catalog, Grain, NotDrafted } from "@agentic-analytics/metrics";
import { sliceParents } from "@agentic-analytics/metrics";
import type { Fact, MetricDef, NotRun, Overview, Scorecard } from "@agentic-analytics/schema";
import type { Workspace } from "@agentic-analytics/store";
import { ConcentrationFacts } from "./concentration-facts.ts";
import { notRun, sectionFacts, setupConcentration, unsplitPackColumns } from "./concentration-pack.ts";
import { type ConcentrationEntry, concentrationSection } from "./concentration-section.ts";
import { pvmReadiness } from "./decomp-inputs.ts";
import { detectInsights, dropFlagged, dropSeasonal } from "./detect.ts";
import { FactBook, type SeriesInfo } from "./factbook.ts";
import { concentrationMembers, measureMetrics } from "./measure.ts";
import { analysesNotRun, COST_ROLES } from "./not-run.ts";
import { filesFacts, overviewFacts } from "./overview.ts";
import { persist } from "./persist.sql.ts";
import { flaggedPeriods } from "./quality-guard.ts";
import { insightChange, type Ranked, rankInsights, topForExplain } from "./rank.ts";
import { recordHistory, recordInsights, recordSplits } from "./record.ts";
import { anyColumnWithRole } from "./roles.sql.ts";
import { planScorecard, scorecardFacts } from "./scorecard.ts";
import { decompose, splitDrivers } from "./splits.ts";
import type { Insight } from "./templates.ts";
import type { Series } from "./types.ts";

export interface AnalyzeOptions {
  readonly from: string;
  readonly to: string;
  readonly grain?: Grain;
  /** The metric the objective is measured in (ranking); defaults to `revenue`, else the first money metric. */
  readonly objectiveMetric?: string;
  /** Members per dimension before the rest is folded into "other" (spec §1: 50). */
  readonly maxMembers?: number;
  /** A dimension with more members than this gets member findings only for this many: the largest changes. */
  readonly maxTemplateMembers?: number;
  /** The KPIs the sales pack could not draft from the roles (metrics `salesKpiPack`), for "Analyses not run" (§13). */
  readonly notDrafted?: readonly NotDrafted[];
}

export interface StoredInsight {
  readonly id: string; // "I1"
  readonly template: string;
  readonly metric: string;
  readonly series: string;
  readonly member?: Series["member"];
  readonly period: string;
  readonly direction: Insight["direction"];
  readonly material: boolean;
  readonly confidence: Insight["confidence"];
  readonly score: number;
  /** role → fact id */
  readonly facts: Readonly<Record<string, string>>;
  readonly details: Readonly<Record<string, unknown>>;
  readonly notes: readonly string[];
  /**
   * Its series' measured points up to the last period, oldest first, at most 36: what a chart draws. Set for the
   * insights in `AnalysisResult.top` only, the ones that become findings with a chart.
   */
  readonly history?: readonly { readonly period: string; readonly fact: string }[];
}

export interface StoredDecomposition {
  readonly id: string; // "X1"
  readonly method: "contribution.v1" | "pvm.v1" | "pvm_margin.v1" | "ratemix.v1";
  readonly insight: string;
  readonly dimension: string;
  readonly facts: Readonly<Record<string, string>>;
  readonly details: Readonly<Record<string, unknown>>;
}

export interface AnalysisResult {
  readonly facts: Fact[];
  readonly insights: StoredInsight[];
  readonly decompositions: StoredDecomposition[];
  /** Ids of the insights that go to EXPLAIN (top 3–7, spec §6). */
  readonly top: string[];
  /** Per `top` entry: the best score in its event group (spec §6), which is what ordered it. */
  readonly topScores: number[];
  /** Tests skipped for lack of data and other open questions. */
  readonly openQuestions: string[];
  /** Analyses that could not run, each with its reason and the roles it needs (analysis-library §13). */
  readonly notRun: NotRun[];
  /** The scorecard section (§12); undefined when the job has no period. */
  readonly scorecard?: Scorecard;
  /** The overview section (§12a); undefined when no additive money metric was measured. */
  readonly overview?: Overview;
  /** The concentration section (§11), one entry per pack dimension. */
  readonly concentration: ConcentrationEntry[];
}

const at = (s: Series, period: string): boolean => s.points.some((p) => p.period === period && Number.isFinite(p.value));

export async function analyzeJob(
  ws: Workspace,
  defs: readonly MetricDef[],
  catalog: Catalog,
  options: AnalyzeOptions,
): Promise<AnalysisResult> {
  const grain = options.grain ?? "month";
  const maxMembers = options.maxMembers ?? 50;
  const maxTemplateMembers = options.maxTemplateMembers ?? 20;
  const range = { from: options.from, to: options.to, grain };
  const series = new Map<string, SeriesInfo>();
  const openQuestions: string[] = [];
  // DECOMPOSE appends its helper metrics (PVM quantities, ratio terms) so the fact book can compile their points.
  const allDefs: MetricDef[] = [...defs];

  // MEASURE (spec §1): every metric per period, and per dimension member (top N + "other").
  const { totals, members, perPeriod, jobPeriods } = await measureMetrics(ws, defs, catalog, range, maxMembers, series, openQuestions);

  // Concentration (analysis-library §11): label names for the dimensions and the pack's windows. The pack also covers
  // the role columns its metric was not split by (a customer id, a product code): their per-period members are read
  // here for the section only, so they make no member series and no member findings.
  const splits = new Map([...members].map(([metric, dims]) => [metric, dims.map((d) => d.dimension)]));
  const unsplit = await unsplitPackColumns(ws, catalog, defs, splits);
  if (unsplit.metric && unsplit.columns.length) {
    await concentrationMembers(ws, unsplit.metric, defs, catalog, range, unsplit.columns, perPeriod);
    splits.set(unsplit.metric, [...(splits.get(unsplit.metric) ?? []), ...unsplit.columns]);
  }
  const setup = await setupConcentration(
    ws,
    catalog,
    defs,
    splits,
    (metric) => (series.get(metric)?.series.points ?? []).map((p) => p.period),
    perPeriod,
    grain,
  );
  // Single-customer dependence (§11.4) is a finding, so it reads only the dimensions the metric was split by: a column
  // measured for the section alone never adds a finding.
  const lead = setup.dimensions.find((d) => !unsplit.columns.includes(d.column));

  // DETECT (spec §3).
  // Periods distorted by a flagged data error: never compared against, and their findings are withheld below.
  const flagged = await flaggedPeriods(ws, defs);
  const detected = detectInsights({
    defs,
    series,
    measured: { totals, members, perPeriod },
    flagged,
    grain,
    maxTemplateMembers,
    pack: { ...(setup.pack ? { metric: setup.pack.id } : {}), ...(lead ? { lead } : {}) },
  });
  openQuestions.push(...detected.openQuestions);

  // DECOMPOSE (spec §4).
  const { splits: decompositions, added } = await decompose(detected.found, { ws, catalog, allDefs, series, members, range });
  const seasonal = dropSeasonal([...detected.found, ...added], series, defs, grain);
  const clean = dropFlagged(seasonal.found, flagged, defs);
  openQuestions.push(...seasonal.openQuestions, ...clean.openQuestions);
  const found = clean.found;

  // RANK (spec §6).
  const objective =
    options.objectiveMetric ?? (defs.find((d) => d.id === "revenue") ?? defs.find((d) => d.unit === "currency"))?.id ?? defs[0]?.id ?? "";
  const objectiveSeries = series.get(objective)?.series;
  const ranked = rankInsights(found, {
    objectiveMetric: objective,
    objectiveTotals: new Map((objectiveSeries?.points ?? []).map((p) => [p.period, p.value])),
    periods: objectiveSeries?.points.map((p) => p.period) ?? [],
    changeOf: insightChange,
  });

  // FACTS: record the numbers of every material insight and its decompositions.
  // Helper metrics (quantities, ratio terms) are compiled by the fact book but aren't report metrics, so their
  // facts carry no metric_id (report integrity only accepts ids from the metric list).
  const book = new FactBook(ws, allDefs, catalog, grain, series, new Set(defs.map((d) => d.id)));
  const stats = new ConcentrationFacts(ws, book, allDefs, catalog, grain, setup.dimOf);
  book.stats = stats;
  const scoreOf = new Map<Insight, Ranked>(ranked.map((r) => [r.insight, r]));
  const { stored, idOf } = await recordInsights(book, found, scoreOf);
  const storedDecomp = await recordSplits(book, decompositions, idOf);
  const drivers = splitDrivers(decompositions);
  const [before, latest] = (totals.find((t) => t.id === objective)?.points ?? []).filter((p) => Number.isFinite(p.value)).slice(-2);
  const fell = before !== undefined && latest !== undefined && latest.value < before.value;
  const explain = topForExplain(ranked, 7, { drivers, objective, slices: sliceParents(defs), fell }).flatMap((r) => {
    const id = idOf.get(r.insight);
    return id ? [{ id, score: r.score }] : [];
  });
  const top = explain.map((e) => e.id);
  const topScores = explain.map((e) => e.score);
  // The Pareto and concentration section (§11): stated whether or not a finding fired.
  for (const d of setup.dimensions) await sectionFacts(book, stats, d.plan, `concentration ${setup.pack?.id} ${d.column}`);
  // The report sections built by code (§11–§13): the scorecard, the concentration facts by label, and what could not run.
  const card = planScorecard(defs, new Map(totals.map((t) => [t.id, t])), jobPeriods, grain);
  const scorecard = card ? await scorecardFacts(book, card) : undefined;
  const packTotal = setup.pack ? totals.find((t) => t.id === setup.pack?.id) : undefined;
  const packBase = card?.rows.find((r) => r.metric === setup.pack?.id)?.vsBase;
  const overview =
    setup.pack && packTotal && card && at(packTotal, card.period)
      ? await overviewFacts(book, {
          def: setup.pack,
          total: packTotal,
          period: card.period,
          grain,
          files: await filesFacts(ws, book, defs, catalog, setup.pack, range),
          ...(packBase && "method" in packBase && packBase.method === "previous_period" ? { base: packBase.periods[0] as string } : {}),
          // One column per kind (a name before its code), as an owner thinks of it: customers, then products.
          dimensions: ["customer", "product"].flatMap((dim) => {
            const column = setup.dimensions.find((d) => d.dim === dim)?.column;
            const split = (members.get(setup.pack?.id ?? "") ?? []).find((m) => m.dimension === column);
            return column && split ? [{ dim, column, series: split.series }] : [];
          }),
        })
      : undefined;
  const byLabel = new Map(book.facts.map((f) => [f.label, f.id]));
  const dependent = new Map(stored.filter((i) => i.template === "dependence.v1").map((i) => [String(i.details.dimension), i.id]));
  const rankedMember = new Map(
    book.facts.flatMap((f) => {
      const member = (f.computation.params?.stat as { member?: unknown } | undefined)?.member;
      return typeof member === "string" ? [[f.id, member] as const] : [];
    }),
  );
  const sales = setup.pack ? await pvmReadiness(ws, catalog, setup.pack) : undefined;
  const insights = await recordHistory(book, stored, top, series);
  const result: AnalysisResult = {
    facts: book.facts,
    insights,
    decompositions: storedDecomp,
    top,
    topScores,
    openQuestions: [...new Set(openQuestions)],
    notRun: analysesNotRun({
      notDrafted: options.notDrafted ?? [],
      metrics: new Set(defs.map((d) => d.id)),
      costRole: await anyColumnWithRole(ws, COST_ROLES),
      ...(sales ? { sales } : {}),
      concentration: notRun(setup, setup.dimensions[0]?.plan),
      grain,
      periods: jobPeriods,
    }),
    ...(scorecard ? { scorecard } : {}),
    ...(overview ? { overview } : {}),
    concentration: concentrationSection(setup, byLabel, dependent, (id) => rankedMember.get(id)),
  };
  await persist(ws, result);
  return result;
}
