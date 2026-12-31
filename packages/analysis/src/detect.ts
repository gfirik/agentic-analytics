// DETECT (analysis-library §3): the templates over every series, then the guards that take findings back (seasonal
// changes, flagged data errors). Pure: nothing here reads the workspace or records a fact.

import type { Grain } from "@agentic-analytics/metrics";
import type { MetricDef } from "@agentic-analytics/schema";
import { MIN_PERIODS } from "./baselines.ts";
import type { PackDimension, SectionPlan } from "./concentration-pack.ts";
import { concentration, dependence } from "./concentration-templates.ts";
import type { SeriesInfo } from "./factbook.ts";
import { isGrossMargin, type Measured } from "./measure.ts";
import { curve, statValue } from "./pareto.ts";
import type { Flagged } from "./quality-guard.ts";
import { touchesFlagged } from "./quality-guard.ts";
import { insightChange } from "./rank.ts";
import { yoyGap } from "./scorecard.ts";
import { seasonalMatch, touchesSeason } from "./seasonal.ts";
import {
  anomalies,
  backToLevel,
  goneQuiet,
  type Insight,
  mixShift,
  newLost,
  periodChange,
  periodOf,
  ratioShift,
  trend,
  trendBreak,
  withYoy,
} from "./templates.ts";
import { isOther, type Series } from "./types.ts";
import { shiftPeriod } from "./windows.ts";

export interface Detected {
  readonly found: Insight[];
  readonly openQuestions: string[];
}

export interface DetectInput {
  readonly defs: readonly MetricDef[];
  readonly series: ReadonlyMap<string, SeriesInfo>;
  readonly measured: Pick<Measured, "totals" | "members" | "perPeriod">;
  /** Periods distorted by a flagged data error, per metric: never compared against. */
  readonly flagged: ReadonlyMap<string, Flagged>;
  readonly grain: Grain;
  readonly maxTemplateMembers: number;
  /** The concentration pack's metric and lead dimension, where single-customer dependence is tested. */
  readonly pack: { readonly metric?: string; readonly lead?: PackDimension & { readonly plan: SectionPlan } };
}

export function detectInsights(input: DetectInput): Detected {
  const { defs, series, flagged, grain, maxTemplateMembers } = input;
  const { totals, members, perPeriod } = input.measured;
  const { lead } = input.pack;
  const openQuestions: string[] = [];
  const found: Insight[] = [];
  // Per metric, the periods that only undo a one-off spike or dip, each with the period of the spike.
  const oneOffs = new Map<string, Map<string, string>>();
  for (const s of totals) {
    const def = series.get(s.id)?.def;
    // Spec §2: the same-period-last-year baseline needs 13+ months; say so rather than skip it silently.
    const values = s.points.filter((p) => Number.isFinite(p.value));
    if (grain === "month" && yoyGap(grain, values[0]?.period, values.at(-1)?.period))
      openQuestions.push(`Year-over-year for ${s.metric} needs ${MIN_PERIODS.yoy_months}+ months; only ${values.length} available.`);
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
    for (const [at, spike] of back) {
      // A spike that comes every year is said to be seasonal, not a one-off.
      const s = series.get(metric)?.series;
      if (s && seasonalMatch(s, spike, grain)) continue;
      openQuestions.push(
        `"${label}" in ${at} went back to about its level before ${spike}, so ${spike} is treated as a one-off and the move back is not reported as a finding.`,
      );
    }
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
        if (input.pack.metric === metric && lead?.column === dimension) {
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
      // Only customers buy or stop buying; a product that stopped selling may have been taken off the shelf.
      if (input.pack.metric === metric && lead?.column === dimension && lead.dim.startsWith("customer"))
        for (const m of list) {
          const quiet = goneQuiet(total, m);
          if (quiet) found.push(quiet);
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
          const pc = periodChange(m, grain, undefined, spike === undefined ? undefined : previous);
          const undone = pc && spike !== undefined && backToLevel(m, pc.period);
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

  return { found, openQuestions };
}

/** A spike or dip that recurs in the same calendar period of another year is seasonal, not a finding. */
export function dropSeasonal(
  found: readonly Insight[],
  series: ReadonlyMap<string, SeriesInfo>,
  defs: readonly MetricDef[],
  grain: Grain,
): Detected {
  const openQuestions: string[] = [];
  const seasonal = found.filter((i) => {
    const s = series.get(i.series)?.series;
    const roles = Object.values(i.roles).flatMap((r) => (r.kind === "point" && r.series === i.series ? [r.period] : []));
    return s ? touchesSeason(s, i.period, roles, grain) : false;
  });
  if (seasonal.length) {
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
  return { found: found.filter((i) => !seasonal.includes(i)), openQuestions };
}

/** Changes that a flagged data error produces (a ×1000 cell) are data quality, not business findings. */
export function dropFlagged(found: readonly Insight[], flagged: ReadonlyMap<string, Flagged>, defs: readonly MetricDef[]): Detected {
  const openQuestions: string[] = [];
  const withheld = found.filter((i) => touchesFlagged(i, flagged));
  if (withheld.length) {
    for (const metric of new Set(withheld.map((i) => i.metric))) {
      const f = flagged.get(metric);
      const label = defs.find((d) => d.id === metric)?.label ?? metric;
      openQuestions.push(
        `Changes in "${label}" around ${[...(f?.periods ?? [])].sort().join(", ")} are not reported as findings: ${f?.why ?? "a flagged data error"}. Correct the value and run again.`,
      );
    }
  }
  return { found: found.filter((i) => !withheld.includes(i)), openQuestions };
}
