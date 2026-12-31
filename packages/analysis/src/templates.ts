// Insight templates (docs/specs/analysis-library.md §3). Each is a pure function over series that returns an
// `Insight`: every number as a `Calc` (or a reference to a measured point), a materiality verdict, a
// confidence, and notes for tests skipped for lack of data (each becomes an open question).
import {
  type Baseline,
  chooseBaseline,
  countWobble,
  type Grain,
  MIN_PERIODS,
  materiality,
  noiseBand,
  relativeChangePct,
} from "./baselines.ts";
import { type Contribution, contribution, contributionCalcs, type MemberChange } from "./decompose.ts";
import { MIN_SPIKE } from "./seasonal.ts";
import { lineSse, mannKendall, mean, median, outlierZ, sse, theilSen } from "./stats.ts";
import { type Calc, type Confidence, calcRef, isOther, type Point, point, type Ref, type Series } from "./types.ts";
import { yearAgoPoint } from "./windows.ts";

export type TemplateId =
  | "period_change.v1"
  | "trend.v1"
  | "trend_break.v1"
  | "anomaly.v1"
  | "top_contributors.v1"
  | "concentration.v1"
  | "dependence.v1"
  | "new_lost.v1"
  | "gone_quiet.v1"
  | "mix_shift.v1"
  | "ratio_shift.v1"
  | "benchmark_gap.v1";

export interface Insight {
  readonly template: TemplateId;
  readonly series: string;
  readonly metric: string;
  readonly member?: Series["member"];
  /** The period the insight is about (the latest period, or the first period after a break). */
  readonly period: string;
  readonly direction: "up" | "down" | "flat";
  readonly material: boolean;
  readonly confidence: Confidence;
  readonly calcs: readonly Calc[];
  /** Named roles → the numbers that fill them (e.g. before, after, change, change_pct). */
  readonly roles: Readonly<Record<string, Ref>>;
  /** Non-numeric details: baseline method, thresholds passed, members. */
  readonly details: Readonly<Record<string, unknown>>;
  /** Tests skipped for lack of data, or checks a reader should know about (open questions). */
  readonly notes: readonly string[];
  /** Decomposition attached by top_contributors.v1. */
  readonly contribution?: Contribution;
}

const dir = (x: number): Insight["direction"] => (x > 0 ? "up" : x < 0 ? "down" : "flat");
/**
 * The reported percent change, only against a positive base (spec §2): from 0 it is undefined, and from a negative
 * base (a loss going −10 → −5) `(a ÷ b − 1)` flips the sign, so no % is stated and the change stands alone.
 */
const pctChange = (name: string, after: Ref, before: Ref, a: number, b: number, unit: Calc["unit"] = "percent"): Calc | undefined =>
  b > 0 ? { name, label: "percent change", value: (a / b - 1) * 100, unit, fn: "pct_change", inputs: [after, before] } : undefined;
const valuesOf = (points: readonly Point[]) => points.map((p) => p.value).filter(Number.isFinite);

function baselineRef(s: Series, b: Baseline, calcs: Calc[]): Ref {
  if (b.method !== "trailing_mean_3") return point(s.id, b.periods[0] ?? "");
  const c: Calc = {
    name: "baseline",
    label: "trailing mean of 3 periods",
    value: b.value,
    unit: s.unit,
    fn: "trailing_mean_3",
    inputs: b.periods.map((p) => point(s.id, p)),
  };
  calcs.push(c);
  return calcRef(c.name);
}

// ── period_change.v1 ───────────────────────────────────────────────────────────────────────────────────────

/** Latest period vs its baseline (spec §2), or vs `against` when the period before is a one-off: Δ, Δ%, and the three-part materiality test. */
export function periodChange(s: Series, grain: Grain = "month", minPct = 5, against?: string): Insight | undefined {
  const i = s.points.length - 1;
  const last = s.points[i];
  const fixed = s.points.find((p) => p.period === against);
  const base: Baseline | undefined =
    fixed && Number.isFinite(fixed.value)
      ? { method: "previous_period", value: fixed.value, periods: [fixed.period] }
      : chooseBaseline(s.points, i, grain);
  if (!last || !base || !Number.isFinite(last.value)) return undefined;
  const calcs: Calc[] = [];
  const before = baselineRef(s, base, calcs);
  const after = point(s.id, last.period);
  const delta: Calc = {
    name: "change",
    label: "change",
    value: last.value - base.value,
    unit: s.unit,
    fn: "delta",
    inputs: [after, before],
  };
  const pct = pctChange("change_pct", after, before, last.value, base.value);
  calcs.push(delta, ...(pct ? [pct] : []));
  // The band comes from period-over-period changes whatever the baseline (spec §2 needs one for every
  // change with 6+ periods). For YoY there are rarely 6 year-over-year changes to measure, so the
  // period-over-period band stands in; recorded in STATE.md.
  const band = noiseBand(s.points, i);
  const m = materiality(delta.value, relativeChangePct(delta.value, base.value), band, mean(valuesOf(s.points)), {
    minPct,
    minAbs: countWobble(s.unit, base.value),
  });
  return {
    template: "period_change.v1",
    series: s.id,
    metric: s.metric,
    ...(s.member ? { member: s.member } : {}),
    period: last.period,
    direction: dir(delta.value),
    material: m.material,
    confidence: m.confidenceCap ? "medium" : "high",
    calcs,
    roles: { before, after, change: calcRef("change"), ...(pct ? { change_pct: calcRef("change_pct") } : {}) },
    details: { baseline: base.method, ...m, ...(band !== undefined ? { noise_band: band } : {}) },
    notes: band === undefined ? ["Fewer than 6 periods: no noise band, so confidence is capped at medium."] : [],
  };
}

// ── trend.v1 ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Sustained direction: Theil–Sen slope + Mann–Kendall test, p < 0.05 (spec §3). Needs 4+ periods. */
export function trend(s: Series): Insight | { readonly skipped: string } {
  const pts = s.points.filter((p) => Number.isFinite(p.value));
  if (pts.length < MIN_PERIODS.trend)
    return { skipped: `Trend test needs ${MIN_PERIODS.trend}+ periods of ${s.metric}; only ${pts.length} available.` };
  const ys = pts.map((p) => p.value);
  const refs = pts.map((p) => point(s.id, p.period));
  const mk = mannKendall(ys);
  const slope: Calc = {
    name: "slope",
    label: "Theil–Sen slope per period",
    value: theilSen(ys),
    unit: s.unit,
    fn: "theil_sen",
    inputs: refs,
  };
  const [first, last] = [pts[0] as Point, pts.at(-1) as Point];
  const [from, to] = [refs[0] as Ref, refs.at(-1) as Ref];
  // Where it started and where it stands: what the report says. The slope is what makes it a trend.
  const across: Calc = {
    name: "across",
    label: "change from the first period to the last",
    value: last.value - first.value,
    unit: s.unit,
    fn: "delta",
    inputs: [to, from],
  };
  const pct = pctChange("across_pct", to, from, last.value, first.value);
  const p: Calc = { name: "p_value", label: "Mann–Kendall p-value", value: mk.p, unit: "ratio", fn: "mann_kendall", inputs: refs };
  return {
    template: "trend.v1",
    series: s.id,
    metric: s.metric,
    ...(s.member ? { member: s.member } : {}),
    period: last.period,
    direction: dir(slope.value),
    material: mk.p < 0.05 && slope.value !== 0,
    confidence: mk.p < 0.01 ? "high" : "medium",
    calcs: [slope, p, across, ...(pct ? [pct] : [])],
    roles: {
      slope: calcRef("slope"),
      p_value: calcRef("p_value"),
      first: from,
      last: to,
      across: calcRef("across"),
      ...(pct ? { across_pct: calcRef("across_pct") } : {}),
    },
    details: { mann_kendall_s: mk.s, z: mk.z, periods: pts.length },
    notes: [],
  };
}

// ── trend_break.v1 ────────────────────────────────────────────────────────────────────────────────────────────

/** From this many points on, a level shift must also beat a straight line. */
const LINE_TEST_PERIODS = 8;
/** The share of a level shift that the break's own period should have moved. */
const EDGE_SHARE = 0.25;

/**
 * Level shift (spec §3): the single split minimizing within-segment SSE, with at least 3 points per side;
 * material when the difference of the segment means exceeds the noise band and, with 8+ points, the two levels
 * fit better than one straight line (steady growth is not a break). Reports the change across the break (last
 * point before → first after) and from the last point before to the latest point.
 */
/** A level that keeps coming back to where it was before has not shifted: at most this share of the later periods may. */
const BACK_SHARE = 0.25;
function comesBack(left: readonly Point[], right: readonly Point[], way: number): boolean {
  const old = median(left.map((p) => p.value));
  return right.filter((p) => (p.value - old) * way <= 0).length > BACK_SHARE * right.length;
}

export function trendBreak(s: Series, minPct = 5): Insight | { readonly skipped: string } {
  const pts = s.points.filter((p) => Number.isFinite(p.value));
  const side = MIN_PERIODS.break_side;
  if (pts.length < 2 * side) return { skipped: `Trend-break test needs ${side}+ periods on each side; ${s.metric} has ${pts.length}.` };
  const values = pts.map((p) => p.value);
  const splits = Array.from({ length: pts.length - 2 * side + 1 }, (_, i) => side + i).map((k) => {
    const [a, b] = [values.slice(0, k), values.slice(k)];
    const edge = (values[k] as number) - (values[k - 1] as number);
    const shift = mean(b) - mean(a);
    const atBreak = Math.sign(edge) === Math.sign(shift);
    return { k, sse: sse(a) + sse(b), atBreak, carried: atBreak && Math.abs(edge) >= EDGE_SHARE * Math.abs(shift) };
  });
  // The finding says what happened in the break's own period, so that change must go the way the level did: with three
  // periods needed on each side, a shift in the last two would otherwise be dated to a flat or rising month before it.
  // A period that moved a real part of the shift is taken first: a fall of 1% is not where a level fell by a third.
  const dated = splits.filter((x) => x.atBreak);
  const carried = dated.filter((x) => x.carried);
  const { k: best, sse: bestSse } = (carried.length ? carried : dated.length ? dated : splits).reduce((a, b) => (b.sse < a.sse ? b : a));
  const left = pts.slice(0, best);
  const right = pts.slice(best);
  const lastBefore = left[left.length - 1] as Point;
  const firstAfter = right[0] as Point;
  const latest = pts[pts.length - 1] as Point;
  const ref = (p: Point) => point(s.id, p.period);
  const meanBefore: Calc = {
    name: "mean_before",
    label: "mean before the break",
    value: mean(left.map((p) => p.value)),
    unit: s.unit,
    fn: "mean",
    inputs: left.map(ref),
  };
  const meanAfter: Calc = {
    name: "mean_after",
    label: "mean after the break",
    value: mean(right.map((p) => p.value)),
    unit: s.unit,
    fn: "mean",
    inputs: right.map(ref),
  };
  const shift: Calc = {
    name: "shift",
    label: "level shift",
    value: meanAfter.value - meanBefore.value,
    unit: s.unit,
    fn: "delta",
    inputs: [calcRef("mean_after"), calcRef("mean_before")],
  };
  const breakChange: Calc = {
    name: "change",
    label: "change across the break",
    value: firstAfter.value - lastBefore.value,
    unit: s.unit,
    fn: "delta",
    inputs: [ref(firstAfter), ref(lastBefore)],
  };
  const breakPct = pctChange("change_pct", ref(firstAfter), ref(lastBefore), firstAfter.value, lastBefore.value);
  const since: Calc = {
    name: "change_since",
    label: "change from before the break to the latest period",
    value: latest.value - lastBefore.value,
    unit: s.unit,
    fn: "delta",
    inputs: [ref(latest), ref(lastBefore)],
  };
  const sincePct = pctChange("change_since_pct", ref(latest), ref(lastBefore), latest.value, lastBefore.value);
  const band = noiseBand(pts, best);
  const shiftPct = meanBefore.value !== 0 ? (shift.value / meanBefore.value) * 100 : Number.NaN;
  const beatsLine = pts.length < LINE_TEST_PERIODS || bestSse < lineSse(pts.map((p) => p.value));
  // One spike lifts a segment's mean but not its median: a level that shifted moves both.
  const typical = median(right.map((p) => p.value)) - median(left.map((p) => p.value));
  const standing =
    Math.sign(typical) === Math.sign(shift.value) &&
    band !== undefined &&
    Math.abs(typical) > band &&
    !comesBack(left, right, Math.sign(shift.value));
  const material =
    dated.length > 0 &&
    standing &&
    beatsLine &&
    band !== undefined &&
    Math.abs(shift.value) > band &&
    Math.abs(shift.value) >= countWobble(s.unit, meanBefore.value) &&
    Math.abs(shiftPct) >= minPct;
  return {
    template: "trend_break.v1",
    series: s.id,
    metric: s.metric,
    ...(s.member ? { member: s.member } : {}),
    period: firstAfter.period,
    direction: dir(shift.value),
    material,
    confidence: pts.length >= 2 * side + 2 ? "high" : "medium",
    calcs: [meanBefore, meanAfter, shift, breakChange, ...(breakPct ? [breakPct] : []), since, ...(sincePct ? [sincePct] : [])],
    roles: {
      before: ref(lastBefore),
      after: ref(firstAfter),
      latest: ref(latest),
      change: calcRef("change"),
      ...(breakPct ? { change_pct: calcRef("change_pct") } : {}),
      shift: calcRef("shift"),
      change_since: calcRef("change_since"),
      ...(sincePct ? { change_since_pct: calcRef("change_since_pct") } : {}),
    },
    details: { split_after: lastBefore.period, noise_band: band, shift_pct: shiftPct },
    notes: [],
  };
}

// ── anomaly.v1 ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Unusual periods (spec §3): the residual of each period vs its previous-period baseline, scored by robust z
 * against the other residuals (`outlierZ`); |z| > 3.5 is an anomaly if the change also clears the % and absolute
 * materiality thresholds (a tiny change can have a large z when the series is otherwise steady). When the other
 * residuals don't spread at all, any change past those thresholds that differs from them is one, with no z.
 * Needs 6+ periods.
 */
export function anomalies(s: Series, threshold = 3.5, minPct = 5): Insight[] | { readonly skipped: string } {
  const pts = s.points.filter((p) => Number.isFinite(p.value));
  if (pts.length < MIN_PERIODS.anomaly)
    return { skipped: `Anomaly test needs ${MIN_PERIODS.anomaly}+ periods of ${s.metric}; only ${pts.length} available.` };
  const residuals = pts.slice(1).map((p, i) => p.value - (pts[i] as Point).value);
  const out: Insight[] = [];
  residuals.forEach((r, i) => {
    const others = residuals.filter((_, j) => j !== i);
    const z = outlierZ(r, others);
    const at = pts[i + 1] as Point;
    const prev = pts[i] as Point;
    // An unusual change must also be a real one: the % and absolute thresholds apply (spec §2 materiality).
    const real = materiality(r, relativeChangePct(r, prev.value), undefined, mean(valuesOf(pts)), {
      minPct,
      minAbs: countWobble(s.unit, prev.value),
    });
    const center = median(others);
    const differs = Math.abs(r - center) > 1e-9 * Math.max(1, Math.abs(r), Math.abs(center));
    const unusual = Number.isFinite(z) ? Math.abs(z) > threshold : differs;
    if (!unusual || !real.passesPct || !real.passesAbs) return;
    const before = point(s.id, prev.period);
    const after = point(s.id, at.period);
    const residual: Calc = {
      name: "change",
      label: "change vs previous period",
      value: r,
      unit: s.unit,
      fn: "delta",
      inputs: [after, before],
    };
    const pct = pctChange("change_pct", after, before, at.value, prev.value);
    // A score that isn't finite is never stored.
    const score: Calc | undefined = Number.isFinite(z)
      ? {
          name: "robust_z",
          label: "robust z of the change",
          value: z,
          unit: "other",
          fn: "robust_z",
          inputs: pts.map((p) => point(s.id, p.period)),
        }
      : undefined;
    out.push({
      template: "anomaly.v1",
      series: s.id,
      metric: s.metric,
      ...(s.member ? { member: s.member } : {}),
      period: at.period,
      direction: dir(r),
      material: true,
      confidence: Math.abs(z) > 2 * threshold ? "high" : "medium",
      calcs: [residual, ...(pct ? [pct] : []), ...(score ? [score] : [])],
      roles: {
        before,
        after,
        change: calcRef("change"),
        ...(pct ? { change_pct: calcRef("change_pct") } : {}),
        ...(score ? { robust_z: calcRef("robust_z") } : {}),
      },
      details: { threshold },
      notes: [],
    });
  });
  return out;
}

/**
 * True when the value in `period` is back at the level of two points earlier (within 8% of it) after moving away in
 * between: the point between them was a one-off, and this period's change only undoes it.
 */
export function backToLevel(s: Series, period: string): boolean {
  const pts = s.points.filter((p) => Number.isFinite(p.value));
  const i = pts.findIndex((p) => p.period === period);
  if (i < 2) return false;
  const [a, b, c] = pts.slice(i - 2, i + 1).map((p) => p.value) as [number, number, number];
  const off = Math.abs(c - a);
  return off < Math.abs(b - a) && off <= MIN_SPIKE * Math.abs(a);
}

// ── year over year ────────────────────────────────────────────────────────────────────────────────────────────

const YOY_TEMPLATES: ReadonlySet<TemplateId> = new Set<TemplateId>(["period_change.v1", "ratio_shift.v1", "trend_break.v1", "anomaly.v1"]);

/**
 * A whole-metric finding with the change of its period against the same period a year earlier: `yoy_change` and, on a
 * positive base, `yoy_change_pct`. Left as it is for a member, when that period has no value or is in `skip`
 * (flagged data), and when the finding is already measured against it.
 */
export function withYoy(i: Insight, s: Series, grain: Grain = "month", skip?: ReadonlySet<string>): Insight {
  if (i.member || !YOY_TEMPLATES.has(i.template)) return i;
  const then = yearAgoPoint(s.points, i.period, grain);
  const now = s.points.find((p) => p.period === i.period);
  if (!then || !now || !Number.isFinite(now.value) || skip?.has(then.period)) return i;
  if (i.roles.before?.kind === "point" && i.roles.before.period === then.period) return i;
  const inputs = [point(s.id, now.period), point(s.id, then.period)] as const;
  const change: Calc = {
    name: "yoy_change",
    label: "change vs the same period last year",
    value: now.value - then.value,
    unit: s.unit,
    fn: "delta",
    inputs,
  };
  const pct = pctChange("yoy_change_pct", inputs[0], inputs[1], now.value, then.value);
  return {
    ...i,
    calcs: [...i.calcs, change, ...(pct ? [pct] : [])],
    roles: { ...i.roles, yoy_change: calcRef("yoy_change"), ...(pct ? { yoy_change_pct: calcRef("yoy_change_pct") } : {}) },
    details: { ...i.details, yoy_period: then.period },
  };
}

// ── top_contributors.v1 ───────────────────────────────────────────────────────────────────────────────────────

/** Which members drove a material change (spec §3): additive contribution (§4.1). */
export function topContributors(
  total: Series,
  members: readonly MemberChange[],
  unit: Series["unit"],
  period: string,
  dimension: string,
): Insight {
  const c = contribution(members, unit);
  const top = c.contributors[0];
  return {
    template: "top_contributors.v1",
    series: total.id,
    metric: total.metric,
    period,
    direction: dir(c.totalDelta.value),
    material: true,
    confidence: "high",
    calcs: contributionCalcs(c),
    roles: {
      change: calcRef(c.totalDelta.name),
      ...(top ? { top_change: calcRef(top.delta.name), top_share: calcRef(top.share.name) } : {}),
    },
    details: { dimension, top: top?.key, positive: c.positive, negative: c.negative },
    notes: [],
    contribution: c,
  };
}

/** Rows without a customer or a product are not one that came or went. */
const isNamed = (m: Series): boolean => m.member?.value !== null && String(m.member?.value ?? "").trim() !== "";

// ── new_lost.v1 ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Members present in the baseline and absent now (value at risk), and the reverse (spec §3). Material when the larger
 * of the two is at least 1% of the metric's mean.
 */
export function newLost(
  metric: string,
  total: Series,
  members: readonly Series[],
  before: string,
  after: string,
  dimension: string,
): Insight | undefined {
  const val = (m: Series, p: string) => m.points.find((x) => x.period === p)?.value ?? 0;
  const known = members.filter((m) => !isOther(m) && isNamed(m));
  const lost = known.filter((m) => val(m, before) > 0 && val(m, after) === 0);
  const gained = known.filter((m) => val(m, before) === 0 && val(m, after) > 0);
  if (!lost.length && !gained.length) return undefined;
  const atRisk: Calc = {
    name: "lost_value",
    label: "value of lost members in the baseline",
    value: lost.reduce((a, m) => a + val(m, before), 0),
    unit: total.unit,
    fn: "sum",
    inputs: lost.map((m) => point(m.id, before)),
  };
  const added: Calc = {
    name: "new_value",
    label: "value of new members",
    value: gained.reduce((a, m) => a + val(m, after), 0),
    unit: total.unit,
    fn: "sum",
    inputs: gained.map((m) => point(m.id, after)),
  };
  return {
    template: "new_lost.v1",
    series: total.id,
    metric,
    period: after,
    direction: dir(added.value - atRisk.value),
    material: Math.max(atRisk.value, added.value) >= 0.01 * Math.abs(mean(valuesOf(total.points))),
    confidence: "high",
    // A side with no members would be a 0 citing nothing (AGENTS.md §2.2): only the sides that exist are facts.
    calcs: [...(lost.length ? [atRisk] : []), ...(gained.length ? [added] : [])],
    roles: {
      ...(lost.length ? { lost_value: calcRef("lost_value") } : {}),
      ...(gained.length ? { new_value: calcRef("new_value") } : {}),
    },
    details: { dimension, lost: lost.map((m) => m.member?.value), new: gained.map((m) => m.member?.value), baseline: before },
    notes: [],
  };
}

// ── gone_quiet.v1 ─────────────────────────────────────────────────────────────────────────────────────────────

/** Fewer buying periods than this say nothing about how often a customer buys. */
const QUIET_MIN_ACTIVE = 3;
/** Silent for longer than this, a customer is history rather than news. */
const QUIET_MAX_PERIODS = 12;

/**
 * A customer who used to buy and has stopped (spec §3): nothing for two periods or more, up to the latest one, and for
 * more than twice the longest gap between its earlier purchases, so a customer who buys every quarter is not called lost
 * after two quiet months. `newLost` sees only the last two periods; this one stays after that. Material when its usual
 * value is at least 1% of the metric's mean.
 */
export function goneQuiet(total: Series, m: Series): Insight | undefined {
  const pts = m.points;
  if (isOther(m) || !m.member || !isNamed(m) || m.unit !== "currency" || pts.some((p) => !Number.isFinite(p.value) || p.value < 0))
    return undefined;
  const active = pts.flatMap((p, i) => (p.value > 0 ? [i] : []));
  const at = active.at(-1);
  if (at === undefined || active.length < QUIET_MIN_ACTIVE) return undefined;
  const quiet = pts.slice(at + 1);
  const gap = Math.max(...active.slice(1).map((x, i) => x - (active[i] as number) - 1));
  if (quiet.length < 2 || quiet.length <= 2 * gap || quiet.length > QUIET_MAX_PERIODS) return undefined;
  const [last, first] = [pts[at] as Point, quiet[0] as Point];
  const usual = mean(pts.slice(active[0], at + 1).map((p) => p.value));
  const [before, after] = [point(m.id, last.period), point(m.id, first.period)];
  const delta: Calc = { name: "change", label: "change", value: -last.value, unit: m.unit, fn: "delta", inputs: [after, before] };
  const pct = pctChange("change_pct", after, before, 0, last.value);
  const since: Calc = {
    name: "quiet_total",
    label: "value since the last purchase",
    value: 0,
    unit: m.unit,
    fn: "sum",
    inputs: quiet.map((p) => point(m.id, p.period)),
  };
  return {
    template: "gone_quiet.v1",
    series: m.id,
    metric: m.metric,
    member: m.member,
    period: first.period,
    direction: "down",
    material: usual >= 0.01 * Math.abs(mean(valuesOf(total.points))),
    confidence: active.length >= 6 && gap === 0 ? "high" : "medium",
    calcs: [delta, ...(pct ? [pct] : []), since],
    roles: {
      before,
      after,
      change: calcRef("change"),
      ...(pct ? { change_pct: calcRef("change_pct") } : {}),
      quiet_total: calcRef("quiet_total"),
    },
    details: { last: last.period, quiet_periods: quiet.length, longest_gap: gap },
    notes: [],
  };
}

// ── mix_shift.v1 ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Share changes between members in percentage points; material if any moves ≥ 3 pp (spec §3). Not stated when a member
 * is negative in either period: shares of a total then run past 100% and mean nothing.
 */
export function mixShift(
  metric: string,
  total: Series,
  members: readonly Series[],
  before: string,
  after: string,
  dimension: string,
  minPp = 3,
): Insight | undefined {
  const val = (m: Series, p: string) => m.points.find((x) => x.period === p)?.value ?? 0;
  const sum = (p: string) => members.reduce((a, m) => a + val(m, p), 0);
  const s0 = sum(before);
  const s1 = sum(after);
  if (!s0 || !s1) return undefined;
  if (members.some((m) => val(m, before) < 0 || val(m, after) < 0)) return undefined;
  const shifts = members
    .map((m) => ({ m, pp: (val(m, after) / s1 - val(m, before) / s0) * 100 }))
    .sort((a, b) => Math.abs(b.pp) - Math.abs(a.pp));
  const top = shifts.find((x) => !isOther(x.m) && isNamed(x.m));
  if (!top) return undefined;
  const refs = members.flatMap((m) => [point(m.id, before), point(m.id, after)]);
  const pp: Calc = {
    name: "share_shift_pp",
    label: `${top.m.member?.value ?? top.m.id} share change (pp)`,
    value: top.pp,
    unit: "percent",
    fn: "share_shift",
    inputs: refs,
  };
  return {
    template: "mix_shift.v1",
    series: total.id,
    metric,
    period: after,
    direction: dir(top.pp),
    material: Math.abs(top.pp) >= minPp,
    confidence: "high",
    calcs: [pp],
    roles: { share_shift_pp: calcRef("share_shift_pp") },
    details: { dimension, member: top.m.member?.value, baseline: before, threshold_pp: minPp },
    notes: [],
  };
}

// ── ratio_shift.v1 ────────────────────────────────────────────────────────────────────────────────────────────

/** Change in a rate metric (spec §3), tested against the noise band. The series values are the rate. */
export function ratioShift(s: Series, grain: Grain = "month"): Insight | undefined {
  const base = periodChange(s, grain);
  return base ? { ...base, template: "ratio_shift.v1", details: { ...base.details, test: "noise_band" } } : undefined;
}

// ── benchmark_gap.v1 ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * Own figure vs an external range (spec §3). Only with web extracts: the range comes from external facts
 * and the insight is always labelled external.
 */
export function benchmarkGap(
  own: { series: Series; period: string },
  range: { low: Ref; high: Ref; lowValue: number; highValue: number },
): Insight | undefined {
  const v = own.series.points.find((p) => p.period === own.period)?.value;
  if (v === undefined) return undefined;
  const ownRef = point(own.series.id, own.period);
  const gapValue = v > range.highValue ? v - range.highValue : v < range.lowValue ? v - range.lowValue : 0;
  const gap: Calc = {
    name: "gap",
    label: "gap to the external range",
    value: gapValue,
    unit: own.series.unit,
    fn: "benchmark_gap.v1",
    inputs: [ownRef, range.low, range.high],
  };
  return {
    template: "benchmark_gap.v1",
    series: own.series.id,
    metric: own.series.metric,
    period: own.period,
    direction: dir(gapValue),
    material: gapValue !== 0,
    confidence: "medium",
    calcs: [gap],
    roles: { own: ownRef, low: range.low, high: range.high, gap: calcRef("gap") },
    details: { external: true },
    notes: ["External benchmark: shown with the External badge and never mixed with the user's numbers."],
  };
}

/** The period of a point role (an insight's `before` or `after`); undefined for a role that isn't one point. */
export const periodOf = (r: Insight["roles"][string] | undefined) => (r?.kind === "point" ? r.period : undefined);
