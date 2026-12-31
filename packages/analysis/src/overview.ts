// The overview (docs/specs/analysis-library.md §12a): what an owner asks first, stated whether or not a finding fired.
// The sales total of the whole report, the customers and products whose sales moved the most in the latest period, and
// the customers to call. Pure planning over measured series, then facts from the fact book.
import type { MetricDef, Overview } from "@agentic-analytics/schema";
import { type FactBook, factOf } from "./factbook.ts";
import { mean } from "./stats.ts";
import { goneQuiet } from "./templates.ts";
import { type Calc, isOther, type Point, point, type Series } from "./types.ts";

/** Members listed per dimension, and customers to call. */
export const MOVERS = 5;
export const CALLS = 5;
/** A change or a usual amount below this share of the metric's usual period is not worth a line. */
export const MIN_SHARE = 0.01;
/** The periods "usually" is worked out over, at most, and the fewest with a sale it needs. */
export const USUAL_PERIODS = 6;
const USUAL_MIN_ACTIVE = 3;
/** A customer who bought less than this share of the usual amount is one to call. */
export const LESS_SHARE = 0.5;
/** The total is stated over at most this many periods: each is a fact the total cites. */
const TOTAL_PERIODS = 36;

export interface OverviewInput {
  readonly def: MetricDef;
  readonly total: Series;
  /** The last period and the one before it that the scorecard compares with; no `base`, no movers. */
  readonly period: string;
  readonly base?: string;
  /** The dimensions to split by, customer first, with their member series. */
  readonly dimensions: readonly { readonly dim: string; readonly column: string; readonly series: readonly Series[] }[];
}

const at = (s: Series, period: string): number => s.points.find((p) => p.period === period)?.value ?? 0;
const named = (s: Series): boolean => !isOther(s) && typeof s.member?.value === "string" && s.member.value.trim() !== "";
const nameOf = (s: Series): string => String(s.member?.value);
const label = (part: string, s: Series, period: string) => `overview.${part}.${s.member?.dimension}[${nameOf(s)}]_${period}`;

/** The members whose value moved the most between two periods, the largest move first. */
export function movers(series: readonly Series[], total: Series, base: string, period: string): Series[] {
  const floor = MIN_SHARE * Math.abs(mean(total.points.filter((p) => Number.isFinite(p.value)).map((p) => p.value)));
  const change = (s: Series) => at(s, period) - at(s, base);
  return series
    .filter((s) => named(s) && change(s) !== 0 && Math.abs(change(s)) >= floor)
    .sort((a, b) => Math.abs(change(b)) - Math.abs(change(a)) || nameOf(a).localeCompare(nameOf(b)))
    .slice(0, MOVERS);
}

export interface Call {
  readonly series: Series;
  readonly reason: "stopped" | "less";
  /** The last period with a sale. */
  readonly last: string;
  /** The points "usually" is the mean of. */
  readonly usual: readonly Point[];
}

/** The customers to call: those who stopped buying, then those who bought less than half of their usual amount. */
export function calls(customers: readonly Series[], total: Series, period: string): Call[] {
  const floor = MIN_SHARE * Math.abs(mean(total.points.filter((p) => Number.isFinite(p.value)).map((p) => p.value)));
  const usualOf = (c: Call) => mean(c.usual.map((p) => p.value));
  const found = customers.filter(named).flatMap((s): Call[] => {
    const pts = s.points.filter((p) => p.period <= period);
    if (pts.some((p) => !Number.isFinite(p.value) || p.value < 0)) return [];
    const first = pts.findIndex((p) => p.value > 0);
    const last = pts.findLastIndex((p) => p.value > 0);
    if (first < 0) return [];
    if (goneQuiet(total, s)?.material) {
      const usual = pts.slice(Math.max(first, last + 1 - USUAL_PERIODS), last + 1);
      return [{ series: s, reason: "stopped", last: pts[last]?.period ?? period, usual }];
    }
    const now = pts.at(-1);
    if (now?.period !== period) return [];
    const usual = pts.slice(Math.max(first, pts.length - 1 - USUAL_PERIODS), -1);
    const usually = mean(usual.map((p) => p.value));
    if (usual.filter((p) => p.value > 0).length < USUAL_MIN_ACTIVE || usually < floor || now.value >= LESS_SHARE * usually) return [];
    // Quiet for longer than any gap before is `goneQuiet`'s to judge; a customer who comes every few periods is not late.
    if (pts.slice(first, -1).some((p) => p.value === 0) && now.value === 0) return [];
    return [{ series: s, reason: "less", last: pts[last]?.period ?? period, usual }];
  });
  const missing = (c: Call) => usualOf(c) - at(c.series, period);
  return found
    .sort(
      (a, b) =>
        Number(b.reason === "stopped") - Number(a.reason === "stopped") ||
        missing(b) - missing(a) ||
        nameOf(a.series).localeCompare(nameOf(b.series)),
    )
    .slice(0, CALLS);
}

/** Records the overview's facts and returns the report section (report-schema §5b). */
export async function overviewFacts(book: FactBook, o: OverviewInput): Promise<Overview> {
  const { def, total, period, base } = o;
  const record = async (name: string, calc: Omit<Calc, "name" | "label">): Promise<string> => {
    const scope = await book.calcs([{ name, label: name, ...calc }], calc.factLabel ?? name, def.id);
    return factOf(scope, name);
  };
  const known = total.points.filter((p) => Number.isFinite(p.value));
  const whole =
    known.length > 1 && known.length <= TOTAL_PERIODS
      ? await record("total", {
          value: known.reduce((a, p) => a + p.value, 0),
          unit: total.unit,
          fn: "sum",
          inputs: known.map((p) => point(total.id, p.period)),
          factLabel: `overview.total.${def.id}_${known[0]?.period}_${known.at(-1)?.period}`,
        })
      : undefined;
  const by: Overview["by"] = [];
  for (const d of base === undefined ? [] : o.dimensions) {
    const members: Overview["by"][number]["members"] = [];
    for (const s of movers(d.series, total, base as string, period)) {
      const [before, after] = [point(s.id, base as string), point(s.id, period)];
      members.push({
        name: nameOf(s),
        before: await book.point(s.id, base as string),
        after: await book.point(s.id, period),
        change: await record("change", {
          value: at(s, period) - at(s, base as string),
          unit: s.unit,
          fn: "delta",
          inputs: [after, before],
          factLabel: label("change", s, period),
        }),
      });
    }
    if (members.length) by.push({ dimension: d.dim, column: d.column, members });
  }
  const customers = o.dimensions.find((d) => d.dim === "customer");
  const call: Overview["call"] = [];
  for (const c of customers ? calls(customers.series, total, period) : [])
    call.push({
      name: nameOf(c.series),
      reason: c.reason,
      last: c.last,
      now: await book.point(c.series.id, period),
      usual: await record("usual", {
        value: mean(c.usual.map((p) => p.value)),
        unit: c.series.unit,
        fn: "mean",
        inputs: c.usual.map((p) => point(c.series.id, p.period)),
        factLabel: label("usual", c.series, period),
      }),
    });
  return { metric_id: def.id, period, ...(base ? { base } : {}), ...(whole ? { total: whole } : {}), by, call };
}
