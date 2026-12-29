// MEASURE → DETECT → DECOMPOSE (ARCHITECTURE §2; docs/specs/analysis-library.md §1–6). Reads every metric
// through the metric compiler (SQL in DuckDB), runs the templates and decomposers, ranks the findings and
// records every number as a fact with its computation and citations (AGENTS.md §2.1–2.2).
import { type Catalog, type Grain, marginDimensions, marginTerms, type NotDrafted, sliceParents } from "@agentic-analytics/metrics";
import type { Fact, MetricDef, NotRun, Scorecard } from "@agentic-analytics/schema";
import type { Workspace } from "@agentic-analytics/store";
import { MIN_PERIODS } from "./baselines.ts";
import { ConcentrationFacts } from "./concentration-facts.ts";
import { notRun, sectionFacts, setupConcentration, unsplitPackColumns } from "./concentration-pack.ts";
import { type ConcentrationEntry, concentrationSection } from "./concentration-section.ts";
import { concentration, dependence } from "./concentration-templates.ts";
import { marginItemDimension, pvmFor, pvmMarginFor, pvmReadiness, rateMixFor, valueAt } from "./decomp-inputs.ts";
import { cancelsOut, type Pvm, type RateMix } from "./decompose.ts";
import { FactBook, factOf, type SeriesInfo } from "./factbook.ts";
import { concentrationMembers, isGrossMargin, measureMetrics } from "./measure.ts";
import { contributionFacts } from "./members.ts";
import { analysesNotRun, COST_ROLES } from "./not-run.ts";
import { curve, statValue } from "./pareto.ts";
import { persist } from "./persist.sql.ts";
import type { PvmMargin } from "./pvm-margin.ts";
import { flaggedPeriods, touchesFlagged } from "./quality-guard.ts";
import { insightChange, type Ranked, rankInsights, TEMPLATE_PRIORITY, topForExplain } from "./rank.ts";
import { anyColumnWithRole } from "./roles.sql.ts";
import { BAND_PERIODS, planScorecard, scorecardFacts, yoyGap } from "./scorecard.ts";
import { seasonalMatch, touchesSeason } from "./seasonal.ts";
import {
  anomalies,
  backToLevel,
  type Insight,
  mixShift,
  newLost,
  periodChange,
  ratioShift,
  topContributors,
  trend,
  trendBreak,
  withYoy,
} from "./templates.ts";
import { isOther, type Series } from "./types.ts";
import { shiftPeriod } from "./windows.ts";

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
  /** Its series' measured points up to the last period, oldest first, at most 36: what a chart draws. */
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
  /** The concentration section (§11), one entry per pack dimension. */
  readonly concentration: ConcentrationEntry[];
}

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
  // Helper metrics (PVM quantities, ratio terms) are registered here so the fact book can compile their points.
  const allDefs: MetricDef[] = [...defs];
  const register = (d: MetricDef) => {
    if (!allDefs.some((x) => x.id === d.id)) allDefs.push(d);
  };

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
  const found: Insight[] = [];
  // Periods distorted by a flagged data error: never compared against, and their findings are withheld below.
  const flagged = await flaggedPeriods(ws, defs);
  // Per metric, the periods that only undo a one-off spike or dip, each with the period of the spike.
  const oneOffs = new Map<string, Map<string, string>>();
  for (const s of totals) {
    const def = series.get(s.id)?.def;
    // Spec §2: the same-period-last-year baseline needs 13+ months; say so rather than skip it silently.
    const known = s.points.filter((p) => Number.isFinite(p.value)).length;
    const values = s.points.filter((p) => Number.isFinite(p.value));
    if (grain === "month" && yoyGap(grain, values[0]?.period, values.at(-1)?.period))
      openQuestions.push(`Year-over-year for ${s.metric} needs ${MIN_PERIODS.yoy_months}+ months; only ${known} available.`);
    const own: Insight[] = [];
    const change = def?.type === "ratio" ? ratioShift(s, grain) : periodChange(s, grain);
    if (change) own.push(change);
    for (const r of [trend(s), trendBreak(s)]) {
      if ("skipped" in r) openQuestions.push(r.skipped);
      else own.push(r);
    }
    const a = anomalies(s);
    if ("skipped" in a) openQuestions.push(a.skipped);
    else {
      // The period after an unusual one that moves the other way, back to the earlier level, is the same event.
      const back = new Map<string, string>();
      for (const spike of a) {
        const next = a.find((x) => periodOf(x.roles.before) === spike.period && x.direction !== spike.direction);
        if (next && backToLevel(s, next.period)) back.set(next.period, spike.period);
      }
      oneOffs.set(s.metric, back);
      own.push(
        ...a.map((i) => {
          const at = [...back].find(([, spike]) => spike === i.period)?.[0];
          return at ? { ...i, notes: [...i.notes, `Back to about the earlier level in ${at}.`] } : i;
        }),
      );
    }
    for (const i of own) {
      const spike = oneOffs.get(s.metric)?.get(i.period);
      if (spike !== undefined && periodOf(i.roles.before) === spike) continue;
      found.push(withYoy(i, s, grain, flagged.get(s.metric)?.periods));
    }
  }
  for (const [metric, back] of oneOffs) {
    const label = defs.find((d) => d.id === metric)?.label ?? metric;
    for (const [at, spike] of back)
      openQuestions.push(
        `"${label}" in ${at} went back to about its level before ${spike}, so ${spike} is treated as a one-off and the move back is not reported as a finding.`,
      );
  }
  for (const [metric, dims] of members) {
    const total = series.get(metric)?.series;
    // A margin's members are split in DECOMPOSE (contribution and margin PVM), not scanned for member findings of their own.
    if (!total || isGrossMargin(series.get(metric)?.def, defs)) continue;
    const periods = total.points.map((p) => p.period);
    const latest = periods[periods.length - 1];
    // When the latest period only undoes a one-off, members are compared with the period before the one-off.
    const spike = latest ? oneOffs.get(metric)?.get(latest) : undefined;
    const previous = spike === undefined ? periods[periods.length - 2] : shiftPeriod(spike, grain, -1);
    for (const { dimension, series: list } of dims) {
      const split = perPeriod.get(`${metric}|${dimension}`);
      const now = latest ? (split?.get(latest) ?? []) : [];
      if (latest && split) {
        // The member on top is kept in `list` unless it is not among the largest by volume over the whole range.
        const topKey = curve(now).positive[0]?.key;
        const top = list.find((s) => s.member?.value === topKey);
        const c = concentration(metric, total, dimension, latest, now, top);
        if (c) found.push(c);
        // Single-customer dependence (§11.4) on the pack's lead dimension.
        if (setup.pack?.id === metric && lead?.column === dimension) {
          const dep = dependence({
            metric,
            total,
            dimension,
            dim: lead.dim,
            period: latest,
            start: lead.plan.windows.ttm.from,
            startShare: statValue("top1_share", split.get(lead.plan.windows.ttm.from) ?? []),
            members: now,
            trend: lead.plan.trend,
            ...(top ? { top } : {}),
          });
          if (dep) found.push(dep);
        }
      }
      if (latest && previous) {
        const nl = newLost(metric, total, list, previous, latest, dimension);
        if (nl) found.push(nl);
        const mx = mixShift(metric, total, list, previous, latest, dimension);
        if (mx) found.push(mx);
      }
      let changes = list
        .filter((m) => !isOther(m))
        .flatMap((m) => {
          const pc = periodChange(m, grain);
          const undone = pc && spike !== undefined && periodOf(pc.roles.before) === spike && backToLevel(m, pc.period);
          return pc && !undone ? [pc] : [];
        });
      // A large dimension (hundreds of products) is narrowed to the members that moved the most, never skipped.
      if (list.length > maxTemplateMembers) {
        const size = (i: Insight) => Math.abs(insightChange(i)?.value ?? 0);
        changes = changes.sort((a, b) => size(b) - size(a)).slice(0, maxTemplateMembers);
      }
      found.push(...changes.filter((i) => i.material));
    }
  }

  // DECOMPOSE (spec §4): every material change of an additive total is split over each dimension;
  // a break also gets the new/lost and mix checks across it.
  interface Split {
    insight: Insight;
    method: StoredDecomposition["method"];
    dimension: string;
    contribution?: Insight;
    pvm?: Pvm;
    pvmMargin?: PvmMargin;
    ratemix?: RateMix;
  }
  const decompositions: Split[] = [];
  // Several templates often detect one change (series, before, after): it is split once, by the highest-priority one
  // (trend break, then anomaly, …), and every one of them carries that split.
  const decomposed = new Map<string, Split[]>();
  const byPriority = [...found].sort((a, b) => TEMPLATE_PRIORITY.indexOf(a.template) - TEMPLATE_PRIORITY.indexOf(b.template));
  for (const insight of byPriority) {
    if (
      !insight.material ||
      insight.member ||
      !["period_change.v1", "trend_break.v1", "anomaly.v1", "ratio_shift.v1"].includes(insight.template)
    )
      continue;
    const before = periodOf(insight.roles.before);
    const after = periodOf(insight.roles.after);
    if (!before || !after) continue;
    const once = `${insight.series}:${before}:${after}`;
    const done = decomposed.get(once);
    if (done) {
      decompositions.push(...done.map((d) => ({ ...d, insight })));
      continue;
    }
    const splits: Split[] = [];
    decomposed.set(once, splits);
    const def = series.get(insight.series)?.def;
    if (!def) continue;
    const marginTerm = isGrossMargin(def, allDefs) ? marginTerms(def, allDefs) : undefined;
    if (def.type === "sum" || def.type === "count" || marginTerm) {
      const itemDimension = marginTerm
        ? await marginItemDimension(
            ws,
            catalog,
            allDefs.find((d) => d.id === marginTerm.revenue),
            marginDimensions(def, allDefs),
          )
        : undefined;
      for (const { dimension, series: list } of members.get(def.id) ?? []) {
        const changes = list
          .map((m) => ({
            key: String(m.member?.value ?? "(none)"),
            series: m.id,
            before: { period: before, value: valueAt(m, before) },
            after: { period: after, value: valueAt(m, after) },
          }))
          .filter((c) => Number.isFinite(c.before.value) && Number.isFinite(c.after.value));
        if (changes.length < 2) continue;
        const total = series.get(def.id)?.series as Series;
        // A level shift can be material while its two edge points are equal (spec §3): with no change between them
        // there is nothing to split into shares. The other splits (new and lost members, mix, PVM) still run.
        if (!cancelsOut(changes))
          splits.push({
            insight,
            method: "contribution.v1",
            dimension,
            contribution: topContributors(total, changes, total.unit, after, dimension),
          });
        if (insight.template === "trend_break.v1") {
          const nl = newLost(def.id, total, list, before, after, dimension);
          if (nl) found.push(nl);
          const mx = mixShift(def.id, total, list, before, after, dimension);
          if (mx) found.push(mx);
        }
        const p = await pvmFor(ws, allDefs, register, catalog, def, dimension, list, before, after, range, series);
        if (p) splits.push({ insight, method: "pvm.v1", dimension, pvm: p });
        const items = members.get(marginTerm?.revenue ?? "")?.find((x) => x.dimension === dimension)?.series;
        const marginSeries = series.get(def.id)?.series;
        if (marginTerm && items && marginSeries && dimension === itemDimension) {
          const pm = await pvmMarginFor(
            ws,
            allDefs,
            register,
            catalog,
            marginTerm,
            items,
            marginSeries,
            dimension,
            before,
            after,
            range,
            series,
          );
          if (pm) splits.push({ insight, method: "pvm_margin.v1", dimension, pvmMargin: pm });
        }
      }
    }
    if (def.type === "ratio") {
      const r = await rateMixFor(ws, allDefs, register, catalog, def, before, after, range, series);
      if (r) splits.push({ insight, method: "ratemix.v1", dimension: r.dimension, ratemix: r.result });
    }
    decompositions.push(...splits);
  }

  // A spike or dip that recurs in the same calendar period of another year is seasonal, not a finding.
  const seasonal = found.filter((i) => {
    const s = series.get(i.series)?.series;
    const roles = Object.values(i.roles).flatMap((r) => (r.kind === "point" && r.series === i.series ? [r.period] : []));
    return s ? touchesSeason(s, i.period, roles, grain) : false;
  });
  if (seasonal.length) {
    found.splice(0, found.length, ...found.filter((i) => !seasonal.includes(i)));
    for (const i of seasonal.filter((x, k, a) => a.findIndex((y) => y.series === x.series) === k)) {
      const s = series.get(i.series)?.series as Series;
      const label = defs.find((d) => d.id === i.metric)?.label ?? i.metric;
      const who = i.member ? ` for “${i.member.value}”` : "";
      const season = [
        i.period,
        ...Object.values(i.roles).flatMap((r) => (r.kind === "point" && r.series === i.series ? [r.period] : [])),
      ].find((p) => seasonalMatch(s, p, grain) !== undefined) as string;
      openQuestions.push(
        `"${label}"${who} in ${season} moved like ${(seasonalMatch(s, season, grain) ?? []).join(" and ")}: treated as seasonal, not reported as a finding.`,
      );
    }
  }

  // Changes that a flagged data error produces (a ×1000 cell) are data quality, not business findings.
  const withheld = found.filter((i) => touchesFlagged(i, flagged));
  if (withheld.length) {
    found.splice(0, found.length, ...found.filter((i) => !withheld.includes(i)));
    for (const metric of new Set(withheld.map((i) => i.metric))) {
      const f = flagged.get(metric);
      const label = defs.find((d) => d.id === metric)?.label ?? metric;
      openQuestions.push(
        `Changes in "${label}" around ${[...(f?.periods ?? [])].sort().join(", ")} are not reported as findings: ${f?.why ?? "a flagged data error"}. Correct the value and run again.`,
      );
    }
  }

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
  const stored: StoredInsight[] = [];
  const scoreOf = new Map<Insight, Ranked>(ranked.map((r) => [r.insight, r]));
  const material = found.filter((i) => i.material).sort((a, b) => (scoreOf.get(b)?.score ?? 0) - (scoreOf.get(a)?.score ?? 0));
  const idOf = new Map<Insight, string>();
  for (const insight of material) {
    const id = `I${stored.length + 1}`;
    // The id makes the context unique: one template on several dimensions of the same series and period (e.g.
    // concentration by customer and by channel) must never share derived facts.
    const context = `${id} ${insight.template} ${insight.series} ${insight.period}`;
    const scope = await book.calcs(insight.calcs, context, insight.metric);
    const facts: Record<string, string> = {};
    for (const [role, ref] of Object.entries(insight.roles)) facts[role] = await book.resolve(ref, scope);
    stored.push({
      id,
      template: insight.template,
      metric: insight.metric,
      series: insight.series,
      ...(insight.member ? { member: insight.member } : {}),
      period: insight.period,
      direction: insight.direction,
      material: insight.material,
      confidence: insight.confidence,
      score: scoreOf.get(insight)?.score ?? 0,
      facts,
      details: insight.details,
      notes: insight.notes,
    });
    idOf.set(insight, id);
  }
  const storedDecomp: StoredDecomposition[] = [];
  // Per split label, the baseline it was first stated for: the same period against another baseline (last year, not
  // the previous period) has other numbers, so its label names that baseline too.
  const baselineOf = new Map<string, string>();
  for (const d of decompositions) {
    const insightId = idOf.get(d.insight);
    if (!insightId) continue;
    const id = `X${storedDecomp.length + 1}`;
    const before = periodOf(d.insight.roles.before) ?? "";
    const plain = `${d.method} ${d.insight.series} ${d.insight.period} by ${d.dimension}`;
    const first = baselineOf.get(plain) ?? before;
    baselineOf.set(plain, first);
    // A margin split always names its baseline: its own labels are fixed (§14).
    const baseline = d.pvmMargin || before !== first ? ` from ${before}` : "";
    const context = `${d.method} ${d.insight.series} ${d.insight.period}${baseline} by ${d.dimension}`;
    const facts: Record<string, string> = {};
    let details: Record<string, unknown> = {};
    if (d.contribution) {
      const scope = await book.calcs(d.contribution.calcs, context, d.insight.metric);
      Object.assign(facts, contributionFacts(d.contribution.contribution, scope));
      facts.total = factOf(scope, "delta:total");
      details = { ...d.contribution.details };
    } else if (d.pvm) {
      const p = d.pvm;
      const calcs = [...p.parts, p.total];
      const scope = await book.calcs(calcs, context, d.insight.metric);
      for (const c of calcs) facts[c.name.replace("pvm:", "")] = factOf(scope, c.name);
    } else if (d.pvmMargin) {
      const p = d.pvmMargin;
      const calcs = [...p.parts, p.total];
      const scope = await book.calcs(calcs, context, d.insight.metric);
      for (const c of calcs) facts[c.name.replace("pvm_margin:", "")] = factOf(scope, c.name);
      details = { items: p.groups };
    } else if (d.ratemix) {
      const r = d.ratemix;
      // Entering/exiting/unattributed effects only exist as facts when such segments do: a 0 with no inputs would cite nothing.
      const calcs = [
        r.mix,
        r.rate,
        ...(r.enteringKeys.length ? [r.entering] : []),
        ...(r.exitingKeys.length ? [r.exiting] : []),
        ...(r.unattributedKeys.length ? [r.unattributed] : []),
      ];
      const scope = await book.calcs(calcs, context);
      for (const c of calcs) facts[c.name.replace("ratemix:", "")] = factOf(scope, c.name);
      details = {
        simpson_risk: r.simpsonRisk,
        segments: r.segments,
        entering: r.enteringKeys,
        exiting: r.exitingKeys,
        unattributed: r.unattributedKeys,
      };
    }
    storedDecomp.push({ id, method: d.method, insight: insightId, dimension: d.dimension, facts, details });
  }

  // The top driver of each contribution split, so a member change that only restates it isn't explained twice.
  const drivers = new Map<Insight, Set<string>>();
  for (const d of decompositions) {
    const top = [...(d.contribution?.contribution?.contributors ?? [])].sort(
      (a, b) => Math.abs(b.share.value) - Math.abs(a.share.value),
    )[0];
    if (top) drivers.set(d.insight, new Set([...(drivers.get(d.insight) ?? []), `${d.dimension}=${top.key}`]));
  }
  const explain = topForExplain(ranked, 7, { drivers, objective, slices: sliceParents(defs) }).flatMap((r) => {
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
  const byLabel = new Map(book.facts.map((f) => [f.label, f.id]));
  const dependent = new Map(stored.filter((i) => i.template === "dependence.v1").map((i) => [String(i.details.dimension), i.id]));
  const sales = setup.pack ? await pvmReadiness(ws, catalog, setup.pack) : undefined;
  // The points each finding's chart draws, recorded last so they never renumber the facts above.
  const insights: StoredInsight[] = [];
  for (const i of stored) {
    const points = (series.get(i.series)?.series.points ?? []).filter((p) => Number.isFinite(p.value)).slice(-BAND_PERIODS);
    const history: { period: string; fact: string }[] = [];
    for (const p of points) history.push({ period: p.period, fact: await book.point(i.series, p.period) });
    insights.push({ ...i, history });
  }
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
    concentration: concentrationSection(setup, byLabel, dependent),
  };
  await persist(ws, result);
  return result;
}

const periodOf = (r: Insight["roles"][string] | undefined) => (r?.kind === "point" ? r.period : undefined);
