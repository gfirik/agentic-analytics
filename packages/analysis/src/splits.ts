// DECOMPOSE (analysis-library §4): every material change of an additive total is split over each dimension;
// a break also gets the new/lost and mix checks across it.
import { type Catalog, type Grain, marginDimensions, marginTerms } from "@agentic-analytics/metrics";
import type { MetricDef } from "@agentic-analytics/schema";
import type { Workspace } from "@agentic-analytics/store";
import { marginItemDimension, pvmFor, pvmMarginFor, rateMixFor, valueAt } from "./decomp-inputs.ts";
import { cancelsOut, type Pvm, type RateMix } from "./decompose.ts";
import type { SeriesInfo } from "./factbook.ts";
import { isGrossMargin, type Measured } from "./measure.ts";
import type { PvmMargin } from "./pvm-margin.ts";
import { TEMPLATE_PRIORITY } from "./rank.ts";
import type { StoredDecomposition } from "./runner.ts";
import { type Insight, mixShift, newLost, periodOf, topContributors } from "./templates.ts";
import type { Series } from "./types.ts";

/** One split of one insight's change, before its numbers are recorded as facts. */
export interface Split {
  insight: Insight;
  method: StoredDecomposition["method"];
  dimension: string;
  contribution?: Insight;
  pvm?: Pvm;
  pvmMargin?: PvmMargin;
  ratemix?: RateMix;
}

export interface SplitInput {
  readonly ws: Workspace;
  readonly catalog: Catalog;
  /** The metric definitions; the helper metrics a split needs (PVM quantities, ratio terms) are appended. */
  readonly allDefs: MetricDef[];
  /** The registered series; the helper series a split needs are added. */
  readonly series: Map<string, SeriesInfo>;
  readonly members: Measured["members"];
  readonly range: { readonly from: string; readonly to: string; readonly grain: Grain };
}

/** `added` are the new/lost and mix findings the splits of a level break turn up, in the order found. */
export async function decompose(found: readonly Insight[], input: SplitInput): Promise<{ splits: Split[]; added: Insight[] }> {
  const { ws, catalog, allDefs, series, members, range } = input;
  const register = (d: MetricDef) => {
    if (!allDefs.some((x) => x.id === d.id)) allDefs.push(d);
  };
  const added: Insight[] = [];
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
          if (nl) added.push(nl);
          const mx = mixShift(def.id, total, list, before, after, dimension);
          if (mx) added.push(mx);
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
  return { splits: decompositions, added };
}

/** The top driver of each contribution split (`dimension=member`), so a member change that only restates it isn't explained twice. */
export function splitDrivers(decompositions: readonly Split[]): Map<Insight, Set<string>> {
  const drivers = new Map<Insight, Set<string>>();
  for (const d of decompositions) {
    const top = [...(d.contribution?.contribution?.contributors ?? [])].sort(
      (a, b) => Math.abs(b.share.value) - Math.abs(a.share.value),
    )[0];
    if (top) drivers.set(d.insight, new Set([...(drivers.get(d.insight) ?? []), `${d.dimension}=${top.key}`]));
  }
  return drivers;
}
