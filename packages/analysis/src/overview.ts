// The overview (docs/specs/analysis-library.md §12a): what an owner asks first, stated whether or not a finding fired.
// The sales total of the whole report, the customers and products whose sales moved the most in the latest period, and
// the customers to call. Pure planning over measured series, then facts from the fact book.

import { type Catalog, compileMetric, type Grain, type MetricQuery } from "@agentic-analytics/metrics";
import type { MetricDef, Overview } from "@agentic-analytics/schema";
import type { Workspace } from "@agentic-analytics/store";
import { type FactBook, factOf, MAX_CITED_ROWS } from "./factbook.ts";
import { fileRows, fileTotal } from "./files.sql.ts";
import { moneyUnits } from "./money.ts";
import { mean } from "./stats.ts";
import { goneQuiet } from "./templates.ts";
import { type Calc, isOther, type Point, point, type Series } from "./types.ts";
import { shiftPeriod } from "./windows.ts";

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
  /** The last period and the one before it that the scorecard compares with; without `base`, the largest of the period. */
  readonly period: string;
  readonly base?: string;
  /** The dimensions to split by, customer first, with their member series. */
  readonly grain: Grain;
  /** What each file adds, when the table is made of several (`filesFacts`). */
  readonly files?: Overview["files"] | undefined;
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

/** The members that brought the most in one period, for a report with nothing to compare it with. */
export function largest(series: readonly Series[], period: string): Series[] {
  return series
    .filter((s) => named(s) && at(s, period) > 0)
    .sort((a, b) => at(b, period) - at(a, period) || nameOf(a).localeCompare(nameOf(b)))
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

/** Files listed one by one at most: more are months of years, and the chart tells them better. */
const MAX_FILES = 40;

/** What each file of a joined table adds to the metric in the report's periods: a fact per file. */
export async function filesFacts(
  ws: Workspace,
  book: FactBook,
  defs: readonly MetricDef[],
  catalog: Catalog,
  def: MetricDef,
  range: MetricQuery,
): Promise<Overview["files"]> {
  const table = def.table === undefined ? undefined : catalog.get(def.table);
  const members = (table?.members ?? []).flatMap((m) => catalog.get(m)?.id ?? []);
  if (!table || !["sum", "count"].includes(def.type) || !members.length || members.length > MAX_FILES) return undefined;
  const out: NonNullable<Overview["files"]> = [];
  for (const member of members) {
    const query = fileTotal(compileMetric(def.id, defs, catalog, { ...range, member }));
    const got = await ws.one<{ value: number; first: string | null; last: string | null }>(query);
    const rows = await ws.all<{ row: number; n: number }>(fileRows(table.name, member, MAX_CITED_ROWS));
    const unit = def.type === "count" ? "count" : def.unit;
    out.push({
      source_id: member,
      total: book.sqlFact({
        label: `overview.file.${def.id}[${member}]`,
        value: got?.value ?? 0,
        unit,
        ...moneyUnits(def, unit),
        metric_id: def.id,
        computation: {
          kind: "sql",
          sql: query.text,
          params: { ...Object.fromEntries(query.params.map((p, i) => [`$${i + 1}`, p])), input_rows: rows[0]?.n ?? 0 },
        },
        citations: rows.length ? [{ source_id: member, rows: rows.map((r) => r.row) }] : [],
      }),
      ...(got?.first ? { first: got.first } : {}),
      ...(got?.last ? { last: got.last } : {}),
    });
  }
  return out;
}

/** Every period from the first to the last, both included. */
function periodRange(first: string, last: string, grain: Grain): string[] {
  const out = [first];
  for (let p = first; p < last && out.length < 600; ) {
    p = shiftPeriod(p, grain, 1);
    out.push(p);
  }
  return out;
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
  for (const d of o.dimensions) {
    const members: Overview["by"][number]["members"] = [];
    if (base === undefined)
      for (const s of largest(d.series, period)) members.push({ name: nameOf(s), after: await book.point(s.id, period) });
    else
      for (const s of movers(d.series, total, base, period)) {
        const [before, after] = [point(s.id, base), point(s.id, period)];
        members.push({
          name: nameOf(s),
          before: await book.point(s.id, base),
          after: await book.point(s.id, period),
          change: await record("change", {
            value: at(s, period) - at(s, base),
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
  const has = new Set(known.filter((p) => p.value !== 0).map((p) => p.period));
  const [first, last] = [known.find((p) => p.value !== 0)?.period, known.at(-1)?.period];
  const gaps =
    first && last && (o.grain === "month" || o.grain === "quarter") ? periodRange(first, last, o.grain).filter((p) => !has.has(p)) : [];
  return {
    metric_id: def.id,
    period,
    ...(base ? { base } : {}),
    ...(whole ? { total: whole } : {}),
    ...(gaps.length ? { gaps } : {}),
    ...(o.files?.length ? { files: o.files } : {}),
    by,
    call,
  };
}
