/** @jsxRuntime automatic */
/** @jsxImportSource react */
// What an owner asks first (report-schema §5b "Overview", §6): how much was sold and how that changed, which customers
// and products moved the most money, and whom to call. All of it is worded here by code from facts the report holds.
import type { Fact, Overview, Report, ScorecardRow } from "@agentic-analytics/schema";
import type { ReactNode } from "react";
import { chartPoints } from "./charts/charts.tsx";
import { HeroChart } from "./charts/hero.tsx";
import { formatPeriodLabel, formatWords, longPeriod } from "./format.ts";
import { type Ctx, metricName, Num } from "./parts.tsx";

/** Below this change, in percent, a period is told as the same as the one before. */
const SAME_PCT = 1;
/** "The lowest month" needs this many to be the lowest of. */
const MIN_FOR_EXTREME = 6;

interface Lead {
  readonly overview: Overview;
  readonly row: ScorecardRow;
  readonly now: Fact;
  readonly before?: { readonly fact: Fact; readonly period: string; readonly change: Fact; readonly pct?: Fact | undefined };
}

type Facts = ReadonlyMap<string, Fact>;

/** The metric the report opens with, from the overview and its scorecard row; undefined in a report without them. */
export function leadOf(report: Pick<Report, "overview" | "scorecard" | "summary">, facts: Facts): Lead | undefined {
  if (report.summary.no_numbers) return undefined;
  const overview = report.overview;
  const row = report.scorecard?.rows.find((r) => r.metric_id === overview?.metric_id);
  const now = row && facts.get(row.value);
  if (!overview || !row || !now) return undefined;
  const base = "na" in row.vs_base || row.vs_base.method !== "previous_period" ? undefined : row.vs_base;
  const period = base?.periods[0] ?? "";
  const fact = facts.get(row.series?.find((s) => s.period === period)?.fact ?? "");
  const change = base && facts.get(base.change);
  if (!fact || !change) return { overview, row, now };
  return { overview, row, now, before: { fact, period, change, pct: base.change_pct ? facts.get(base.change_pct) : undefined } };
}

const isSame = (l: Lead) => l.before?.change.value === 0 || (l.before?.pct !== undefined && Math.abs(l.before.pct.value) < SAME_PCT);

/** "Revenue fell by 5.3 million in December 2026": the report's first sentence. `amount` draws its number. */
function say(l: Lead, name: string, amount: (f: Fact) => ReactNode): ReactNode[] {
  const when = ` in ${longPeriod(l.overview.period)}`;
  if (!l.before) return [`${name} was `, amount(l.now), when];
  if (isSame(l)) return [`${name} stayed about the same${when}`];
  return [`${name} ${l.before.change.value < 0 ? "fell" : "rose"} by `, amount(l.before.change), when];
}

/** The same sentence as text, for the doors that show no page. */
export const leadText = (report: Report, facts: Facts): string | undefined => {
  const l = leadOf(report, facts);
  if (!l) return undefined;
  const name = report.metrics.find((m) => m.id === l.overview.metric_id)?.label ?? "Revenue";
  return say(l, name, formatWords).join("");
};

export function Hero({ lead, report, ctx, children }: { lead: Lead; report: Report; ctx: Ctx; children?: ReactNode }) {
  const { overview, row, before } = lead;
  const name = metricName(overview.metric_id, ctx);
  const points = chartPoints(row.series, ctx, 2);
  const values = (points ?? []).map((p) => p.value);
  const each = report.period.grain;
  const extreme =
    values.length < MIN_FOR_EXTREME || values.filter((v) => v === lead.now.value).length > 1
      ? undefined
      : lead.now.value === Math.min(...values)
        ? "lowest"
        : lead.now.value === Math.max(...values)
          ? "highest"
          : undefined;
  const falls = (before?.change.value ?? 0) < 0;
  const copies = copiedFiles(report);
  const yoy = "na" in row.yoy || !row.yoy.change_pct ? undefined : { period: row.yoy.period, id: row.yoy.change_pct };
  return (
    <>
      <div className="say">
        <h1>
          {say(lead, name, (f) => (
            <Num key="n" id={f.id} ctx={ctx} words />
          ))}
        </h1>
        <div className="sub">
          <p>
            {before ? (
              <>
                <Num id={row.value} ctx={ctx} />, against <Num id={before.fact.id} ctx={ctx} /> in {formatPeriodLabel(before.period)}
                {before.pct && !isSame(lead) && lead.now.value >= 0 && before.fact.value > 0 ? (
                  <>
                    . That is <Num id={before.pct.id} ctx={ctx} size /> {falls ? "less" : "more"}
                  </>
                ) : null}
                {extreme ? `, and the ${extreme} ${each} in this report` : ""}.
              </>
            ) : null}
            {yoy ? (
              <>
                {" "}
                Against {formatPeriodLabel(yoy.period)} it is <Num id={yoy.id} ctx={ctx} signed />.
              </>
            ) : null}
          </p>
          {overview.total ? (
            <p>
              The whole period adds up to <Num id={overview.total} ctx={ctx} />
              {overview.files?.length ? (
                <>
                  , from <a href="#files">{overview.files.length} files</a>
                </>
              ) : null}
              .
            </p>
          ) : null}
          {overview.gaps?.length ? (
            <p className="gap">
              There are no sales for {listed(overview.gaps.map(formatPeriodLabel))} in these files. If you did sell then, a file is missing.
            </p>
          ) : null}
          {overview.not_counted?.length ? (
            <p className="gap">
              Not counted here:{" "}
              {listed(
                overview.not_counted.map(
                  (f) =>
                    `${f.file} (${f.first === f.last ? formatPeriodLabel(f.first) : `${formatPeriodLabel(f.first)} to ${formatPeriodLabel(f.last)}`})`,
                ),
              )}
              . The columns are not the same as in the other files.
            </p>
          ) : null}
          {lead.now.currency === "XXX" ? <p>Your files do not say which currency this is, so none is shown.</p> : null}
          {copies.length ? (
            <p>
              {listed(copies)} {copies.length > 1 ? "were" : "was"} sent twice and counted once.
            </p>
          ) : null}
          {children}
        </div>
      </div>
      {points ? <HeroChart points={points} label={name} base={before?.period} /> : null}
    </>
  );
}

/** The files that came twice, by the names the engine wrote in its note. */
export const copiedFiles = (report: Report): string[] => [
  ...new Set(
    report.data_quality
      .filter((q) => q.kind === "duplicate_file")
      .flatMap((q) => [...q.description.matchAll(/“([^”]+)”/g)].map((m) => m[1] as string)),
  ),
];

/**
 * Under "What changed": the largest fall of a customer and of a product when no finding names it. A finding is a move
 * beyond the usual ups and downs, and an owner who has just read of a larger one above asks where it went.
 */
export function LargestFalls({ overview, findings, ctx }: { overview: Overview; findings: Report["findings"]; ctx: Ctx }) {
  const value = (id: string | undefined) => (id && ctx.facts.get(id)?.value) || 0;
  const told = (name: string) => findings.some((f) => f.title.includes(`“${name}”`));
  const falls = overview.by
    .flatMap((d) => {
      const [most] = d.members.filter((m) => value(m.change) < 0).sort((a, b) => value(a.change) - value(b.change));
      return most?.change && !told(most.name) ? [{ name: most.name, change: most.change }] : [];
    })
    .sort((a, b) => value(a.change) - value(b.change));
  if (!falls.length) return null;
  return (
    <p>
      The largest {falls.length > 1 ? "falls" : "fall"} in money, in {formatPeriodLabel(overview.period)}:{" "}
      {falls.map((f, i) => (
        <span key={f.name}>
          {i ? " and " : ""}
          {f.name}{" "}
          <span className="nw">
            (<Num id={f.change} ctx={ctx} signed />)
          </span>
        </span>
      ))}
      . The list below keeps to moves beyond the usual ups and downs.
    </p>
  );
}

const listed = (names: readonly string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(names);

/** What each file adds to the total, so an owner can hold it against their own figures. */
export function Files({ overview, report, ctx }: { overview: Overview; report: Report; ctx: Ctx }) {
  if (!overview.files?.length) return null;
  const source = new Map(report.sources.map((s) => [s.id, s]));
  const name = (id: string) => source.get(id)?.file ?? id;
  const sheetOf = (id: string) => {
    const at = source.get(id)?.locator;
    return at && "sheet" in at ? at.sheet : undefined;
  };
  const twice = new Set(overview.files.map((f) => name(f.source_id)).filter((n, i, all) => all.indexOf(n) !== i));
  return (
    <section aria-labelledby="files">
      <h2 id="files">What was counted</h2>
      <table className="files">
        <thead>
          <tr>
            <th scope="col">File</th>
            <th scope="col">Sales from</th>
            <th scope="col" className="r">
              {metricName(overview.metric_id, ctx)}
            </th>
          </tr>
        </thead>
        <tbody>
          {overview.files.map((f) => {
            const sheet = twice.has(name(f.source_id)) ? sheetOf(f.source_id) : undefined;
            return (
              <tr key={f.source_id}>
                <td>{sheet ? `${name(f.source_id)}, ${sheet}` : name(f.source_id)}</td>
                <td>
                  {f.first && f.last
                    ? f.first === f.last
                      ? formatPeriodLabel(f.first)
                      : `${formatPeriodLabel(f.first)} to ${formatPeriodLabel(f.last)}`
                    : "Nothing: its sales are in another file, or outside this report"}
                </td>
                <td className="r">
                  <Num id={f.total} ctx={ctx} />
                </td>
              </tr>
            );
          })}
        </tbody>
        {overview.total ? (
          <tfoot>
            <tr>
              <td colSpan={2}>All files</td>
              <td className="r">
                <Num id={overview.total} ctx={ctx} />
              </td>
            </tr>
          </tfoot>
        ) : null}
      </table>
    </section>
  );
}

const HEADING: Readonly<Record<string, string>> = { customer: "By customer", product: "By product" };

/** The largest moves in money on one scale, and the customers to call. */
export function Movers({ overview, grain, ctx }: { overview: Overview; grain: Report["period"]["grain"]; ctx: Ctx }) {
  const value = (id: string) => ctx.facts.get(id)?.value ?? 0;
  // With nothing to compare with, the bars show what each brought.
  const shown = (m: Overview["by"][number]["members"][number]) => m.change ?? m.after;
  const max = Math.max(...overview.by.flatMap((d) => d.members.map((m) => Math.abs(value(shown(m))))), 0);
  if (!overview.by.length && !overview.call.length) return null;
  const each = grain;
  return (
    <div className="first">
      {overview.by.map((d) => (
        <section key={d.column} aria-label={HEADING[d.dimension] ?? d.dimension}>
          <h2>{overview.base ? (HEADING[d.dimension] ?? `By ${d.dimension}`) : `Largest ${d.dimension}s`}</h2>
          <p className="hint">
            {formatPeriodLabel(overview.period)}
            {overview.base ? ` against ${formatPeriodLabel(overview.base)}` : ""}
          </p>
          <ul className="moves">
            {d.members.map((m) => (
              <li key={m.name}>
                <span className="who">{m.name}</span>
                <span className="amount">
                  <Num id={shown(m)} ctx={ctx} signed={m.change !== undefined} />
                </span>
                <span className="track" aria-hidden="true">
                  <i
                    className={value(shown(m)) < 0 ? "down" : "up"}
                    style={{ width: `${((Math.abs(value(shown(m))) / max) * 100).toFixed(1)}%` }}
                  />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {overview.call.length ? (
        <section aria-labelledby="call">
          <h2 id="call">Call first</h2>
          <p className="hint">Customers who used to buy more</p>
          <ul className="calls">
            {overview.call.map((c) => (
              <li key={c.name}>
                <span className="who">{c.name}</span>
                <span className="why">
                  Usually about <Num id={c.usual} ctx={ctx} words /> a {each}.{" "}
                  {c.reason === "stopped" ? (
                    `Nothing since ${formatPeriodLabel(c.last)}.`
                  ) : value(c.now) === 0 ? (
                    `Nothing in ${formatPeriodLabel(overview.period)}.`
                  ) : (
                    <>
                      Only <Num id={c.now} ctx={ctx} words /> in {formatPeriodLabel(overview.period)}.
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
