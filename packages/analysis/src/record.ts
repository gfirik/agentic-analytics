// Records the numbers of the ranked insights, their splits and their chart points as facts (AGENTS.md §2.1–2.2). The
// order of these calls is the order of the fact numbers.

import { type FactBook, factOf, type SeriesInfo } from "./factbook.ts";
import { contributionFacts } from "./members.ts";
import type { Ranked } from "./rank.ts";
import type { StoredDecomposition, StoredInsight } from "./runner.ts";
import { BAND_PERIODS } from "./scorecard.ts";
import type { Split } from "./splits.ts";
import { type Insight, periodOf } from "./templates.ts";

/** Records every material insight, highest score first; `idOf` is each recorded insight's id. */
export async function recordInsights(
  book: FactBook,
  found: readonly Insight[],
  scoreOf: ReadonlyMap<Insight, Ranked>,
): Promise<{ stored: StoredInsight[]; idOf: Map<Insight, string> }> {
  const stored: StoredInsight[] = [];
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
  return { stored, idOf };
}

/** Records each split of a recorded insight. */
export async function recordSplits(
  book: FactBook,
  splits: readonly Split[],
  idOf: ReadonlyMap<Insight, string>,
): Promise<StoredDecomposition[]> {
  const storedDecomp: StoredDecomposition[] = [];
  // Per split label, the baseline it was first stated for: the same period against another baseline (last year, not
  // the previous period) has other numbers, so its label names that baseline too.
  const baselineOf = new Map<string, string>();
  for (const d of splits) {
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
  return storedDecomp;
}

/**
 * The points each finding's chart draws. EXPLAIN reads them from the `top` insights only (its findings), so no other
 * insight gets these facts. Call it after every other fact is recorded, so the points never renumber them.
 */
export async function recordHistory(
  book: FactBook,
  stored: readonly StoredInsight[],
  top: readonly string[],
  series: ReadonlyMap<string, SeriesInfo>,
): Promise<StoredInsight[]> {
  const insights: StoredInsight[] = [];
  const charted = new Set(top);
  for (const i of stored) {
    if (!charted.has(i.id)) {
      insights.push(i);
      continue;
    }
    const points = (series.get(i.series)?.series.points ?? []).filter((p) => Number.isFinite(p.value)).slice(-BAND_PERIODS);
    const history: { period: string; fact: string }[] = [];
    for (const p of points) history.push({ period: p.period, fact: await book.point(i.series, p.period) });
    insights.push({ ...i, history });
  }
  return insights;
}
