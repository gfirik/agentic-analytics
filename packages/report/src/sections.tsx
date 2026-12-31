/** @jsxRuntime automatic */
/** @jsxImportSource react */
// The report sections built by code in M15 (report-schema §5b, §6): the scorecard, concentration, analyses not run, and
// the column roles and table kinds. Every number is a fact rendered as a clickable button; nothing is computed here.
import type { Concentration, NotRunReason, Report, ScorecardRow } from "@agentic-analytics/schema";
import { chartPoints, ShareBar, Sparkline, TrendChart } from "./charts/charts.tsx";
import { formatPeriodLabel } from "./format.ts";
import { type Ctx, metricName, Num, Text } from "./parts.tsx";

const NA: Readonly<Record<string, string>> = {
  too_few_periods: "Not enough history to compare",
  grain_not_comparable: "Not compared at this level",
};
const na = (reason: NotRunReason) => <span className="muted">{NA[reason] ?? `Not available: ${reason.replace(/_/g, " ")}`}</span>;

type Measured<T> = Exclude<T, { na: unknown }>;

function Change({ part, against, ctx }: { part: Measured<ScorecardRow["vs_base" | "yoy"]>; against: string; ctx: Ctx }) {
  const rise = ctx.facts.get(part.change)?.value ?? 0;
  if (rise === 0) return <p className="delta muted">Same as {against}</p>;
  return (
    <p className="delta">
      <span aria-hidden="true">{rise > 0 ? "▲" : "▼"}</span> <Num id={part.change_pct ?? part.change} ctx={ctx} signed />{" "}
      <span className="muted">
        {part.change_pct ? (
          <>
            (<Num id={part.change} ctx={ctx} signed />){" "}
          </>
        ) : null}
        <span className="base">vs {against}</span>
      </span>
    </p>
  );
}

/** What the baseline is, by name: the previous value is not always from the month before. */
const baseName = (b: Measured<ScorecardRow["vs_base"]>) =>
  b.method === "previous_period"
    ? formatPeriodLabel(b.periods[0] ?? "")
    : `the average of ${b.periods.map((p) => formatPeriodLabel(p)).join(", ")}`;

function Tile({ r, ctx }: { r: ScorecardRow; ctx: Ctx }) {
  const label = metricName(r.metric_id, ctx);
  const points = chartPoints(r.series, ctx);
  return (
    <article className="tile panel" data-metric={r.metric_id}>
      <h3>{label}</h3>
      <p className="big">
        <Num id={r.value} ctx={ctx} />
      </p>
      {"na" in r.vs_base ? null : <Change part={r.vs_base} against={baseName(r.vs_base)} ctx={ctx} />}
      {"na" in r.yoy ? null : <Change part={r.yoy} against={formatPeriodLabel(r.yoy.period)} ctx={ctx} />}
      {"na" in r.vs_base && "na" in r.yoy ? <p className="delta">{na(r.vs_base.na)}</p> : null}
      {points ? <Sparkline points={points} label={label} /> : null}
      <p className="hint">
        {r.material === null ? (
          "Too little history to say what is usual"
        ) : r.material ? (
          <b>More than its usual ups and downs</b>
        ) : (
          "Its usual ups and downs"
        )}
      </p>
    </article>
  );
}

/**
 * The rows without those that say an earlier one again: a model may draft "Total Revenue" over the paid lines beside our revenue
 * without the refunded ones. Only the numbers show that both are one, so rows with the same unit and the same value in every
 * period, two or more that differ, are one tile. The metric the report opened with counts as the first.
 */
export function withoutRepeats(rows: readonly ScorecardRow[], told: string | undefined, ctx: Pick<Ctx, "facts">): ScorecardRow[] {
  const seen = new Set<string>();
  return [...rows]
    .sort((a, b) => Number(b.metric_id === told) - Number(a.metric_id === told))
    .filter((r) => {
      const points = (r.series ?? []).map((p) => ({ period: p.period, fact: ctx.facts.get(p.fact) }));
      const values = points.map((p) => p.fact?.value);
      // A number that never moves (five customers every month) is no proof that two metrics are one.
      if (new Set(values).size < 2 || values.includes(undefined)) return true;
      const key = JSON.stringify([points[0]?.fact?.unit, ...points.map((p) => [p.period, Number(p.fact?.value.toPrecision(12))])]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/**
 * The scorecard (analysis-library §12): each KPI's latest value, its changes by name, its history and materiality. `told` is the metric
 * the report already opened with.
 */
export function ScorecardView({
  scorecard,
  told,
  ctx,
}: {
  scorecard: NonNullable<Report["scorecard"]>;
  told?: string | undefined;
  ctx: Ctx;
}) {
  const rows = withoutRepeats(scorecard.rows, told, ctx).filter((r) => r.metric_id !== told);
  return rows.length === 0 ? null : (
    <section aria-labelledby="scorecard">
      <h2 id="scorecard">{formatPeriodLabel(scorecard.period)} at a glance</h2>
      <div className="tiles">
        {rows.map((r) => (
          <Tile key={r.metric_id} r={r} ctx={ctx} />
        ))}
      </div>
    </section>
  );
}

const SHARE_COLUMNS = ["top1", "top3", "top5", "top10", "hhi"] as const;
const SHARE_HEAD: Readonly<Record<(typeof SHARE_COLUMNS)[number], string>> = {
  top1: "Top 1",
  top3: "Top 3",
  top5: "Top 5",
  top10: "Top 10",
  hhi: "HHI",
};

/** The report's latest period and grain: which share rows are the section's own and which are the trend's history. */
export interface SharePeriods {
  readonly latest: string;
  readonly grain: Report["period"]["grain"];
}

/**
 * The share rows the table shows (§11.2): the trailing year, the latest period and each calendar year. The per-period
 * history behind the trend stays in the facts. Chosen by period, not by which top-N shares are stated: a dimension with
 * three members or fewer has no top-3 share in any period.
 */
function shownShares(shares: Concentration["shares"], at: SharePeriods): Concentration["shares"] {
  const calendarYear = (p: string) => at.grain !== "year" && /^\d{4}$/.test(p);
  return shares.filter((s) => s.period === "ttm" || s.period === at.latest || calendarYear(s.period));
}

const CLASS_NAME = { A: "Biggest", B: "Middle", C: "Smallest" } as const;
const CLASS_TONE = { A: "s0", B: "s1", C: "s2" } as const;

/** One metric and dimension's Pareto classes, top-N shares and HHI trend (analysis-library §11). */
function ConcentrationEntry({ c, at, ctx }: { c: Concentration; at: SharePeriods; ctx: Ctx }) {
  const shares = shownShares(c.shares, at);
  const latest = c.pareto.find((w) => w.window === "ttm") ?? c.pareto[0];
  // One point per period of the report's own grain: the trailing-year and calendar-year rows are other windows.
  const perPeriod = c.shares.filter((s) => s.top1 && s.period !== "ttm" && s.period.length === at.latest.length);
  const top1 = chartPoints(
    perPeriod.map((s) => ({ period: s.period, fact: s.top1 ?? "" })),
    ctx,
  );
  return (
    <div className="panel">
      <h3>
        {metricName(c.metric_id, ctx)} by {c.dimension.replace(/_/g, " ")}
        {c.dependence ? (
          <span className="muted">
            {" "}
            · see <a href={`#${c.dependence}`}>{c.dependence}</a>
          </span>
        ) : null}
      </h3>
      {latest ? (
        <>
          <p className="hint">
            The largest, {formatPeriodLabel(latest.from)} to {formatPeriodLabel(latest.to)}
          </p>
          {latest.largest ? (
            <table className="largest">
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Amount</th>
                  <th scope="col">Share</th>
                </tr>
              </thead>
              <tbody>
                {latest.largest.map((m) => (
                  <tr key={m.name}>
                    <th scope="row">{m.name}</th>
                    <td>
                      <Num id={m.value} ctx={ctx} />
                    </td>
                    <td>
                      <Num id={m.share} ctx={ctx} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </>
      ) : null}
      <details>
        <summary className="hint">More: how the shares moved</summary>
        {top1 ? <TrendChart points={top1} label={`Share of the largest ${c.dimension.replace(/_/g, " ")}`} ctx={ctx} /> : null}
        {latest ? (
          <>
            <ShareBar
              parts={latest.classes.map((k) => ({ name: CLASS_NAME[k.class], share: k.share, tone: CLASS_TONE[k.class] }))}
              ctx={ctx}
            />
            <ul className="legend">
              {latest.classes.map((k) => (
                <li key={k.class}>
                  <span className={`key ${CLASS_TONE[k.class]}`} /> {CLASS_NAME[k.class]}: <Num id={k.count} ctx={ctx} />
                </li>
              ))}
            </ul>
          </>
        ) : null}
        <div className="grid">
          {c.pareto.map((w) => (
            <table key={w.window}>
              <caption>
                {w.window === "ttm" ? "Trailing year" : "The year before"} {w.from} – {w.to}: <Num id={w.members} ctx={ctx} /> members
              </caption>
              <thead>
                <tr>
                  <th scope="col">Class</th>
                  <th scope="col">Members</th>
                  <th scope="col">Value</th>
                  <th scope="col">Share</th>
                </tr>
              </thead>
              <tbody>
                {w.classes.map((k) => (
                  <tr key={k.class}>
                    <th scope="row">{k.class}</th>
                    <td>
                      <Num id={k.count} ctx={ctx} />
                    </td>
                    <td>
                      <Num id={k.value} ctx={ctx} />
                    </td>
                    <td>
                      <Num id={k.share} ctx={ctx} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
          {shares.length ? (
            <table>
              <caption>Share of the largest members</caption>
              <thead>
                <tr>
                  <th scope="col">Period</th>
                  {SHARE_COLUMNS.map((k) => (
                    <th key={k} scope="col">
                      {SHARE_HEAD[k]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shares.map((s) => (
                  <tr key={s.period}>
                    <th scope="row">{s.period === "ttm" ? "trailing year" : s.period}</th>
                    {SHARE_COLUMNS.map((k) => {
                      const id = s[k];
                      return <td key={k}>{id ? <Num id={id} ctx={ctx} /> : <span className="muted">—</span>}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </div>
        {c.trend ? (
          <p className="muted">
            HHI trend: <Num id={c.trend.hhi_slope} ctx={ctx} /> per period (Mann–Kendall p <Num id={c.trend.hhi_p} ctx={ctx} />)
            {c.trend.top1_slope && c.trend.top1_p ? (
              <>
                ; top member's share: <Num id={c.trend.top1_slope} ctx={ctx} /> per period (p <Num id={c.trend.top1_p} ctx={ctx} />)
              </>
            ) : null}
            .
          </p>
        ) : null}
      </details>
    </div>
  );
}

export function ConcentrationView({ entries, at, ctx }: { entries: readonly Concentration[]; at: SharePeriods; ctx: Ctx }) {
  return (
    <section aria-labelledby="concentration">
      <h2 id="concentration">Who and what you depend on</h2>
      <div className="list">
        {entries.map((c) => (
          <ConcentrationEntry key={`${c.metric_id}/${c.column}`} c={c} at={at} ctx={ctx} />
        ))}
      </div>
    </section>
  );
}

/** What could not be computed from the data and why (analysis-library §13). The reasons carry no numbers. */
export function NotRunView({ entries }: { entries: NonNullable<Report["analyses_not_run"]> }) {
  return (
    <section aria-labelledby="not-run">
      <h2 id="not-run">What could not be worked out</h2>
      <ul>
        {entries.map((n) => (
          <li key={`${n.analysis}/${n.reason_code}`}>
            {n.reason}
            {n.needs.length ? <span className="muted"> Needs: {n.needs.map((x) => x.replace(/_/g, " ")).join(", ")}.</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

const KIND_LABEL: Record<string, string> = {
  sales_lines: "sales lines",
  invoices: "invoices",
  bills: "bills",
  inventory_snapshot: "inventory snapshot",
  bank_cash: "bank and cash",
  budget_plan: "budget or plan",
  period_summary: "period summary",
  other: "other",
};

/** Table kinds, the business model and each table's column roles with their evidence (report-schema §5b, §6). */
export function SemanticsView({ report, ctx }: { report: Report; ctx: Ctx }) {
  const tables = [...new Set([...(report.table_kinds ?? []).map((k) => k.table_id), ...(report.roles ?? []).map((r) => r.table_id)])];
  const file = (id: string) => report.sources.find((s) => s.id === id)?.file ?? id;
  return (
    <section aria-labelledby="semantics">
      <h2 id="semantics">What each column was read as</h2>
      {report.business_model ? (
        <p>
          Business model: <b>{report.business_model.model}</b>{" "}
          <span className={`tag ${report.business_model.status === "confirmed" ? "ok" : "warn"}`}>{report.business_model.status}</span>
        </p>
      ) : null}
      <div className="list">
        {tables.map((t) => {
          const kind = report.table_kinds?.find((k) => k.table_id === t);
          const roles = (report.roles ?? []).filter((r) => r.table_id === t);
          return (
            <div key={t} className="panel">
              <p>
                <span className="mono">{t}</span> {file(t)}
                {kind ? (
                  <>
                    {" "}
                    <span className="tag ok">{KIND_LABEL[kind.kind] ?? kind.kind}</span>
                  </>
                ) : null}
              </p>
              {roles.length ? (
                <details>
                  <summary className="hint">Columns</summary>
                  <ul>
                    {roles.map((r) => (
                      <li key={r.column}>
                        <span className="mono">{r.column}</span> is <b>{r.role.replace(/_/g, " ")}</b>{" "}
                        <span className={`tag ${r.status === "confirmed" ? "ok" : "warn"}`}>{r.status}</span>{" "}
                        <span className="muted">
                          {r.evidence
                            .filter((e) => e.kind !== "type")
                            .map((e, i) => (
                              <span key={`${i}-${e.kind}`}>
                                {i ? "; " : ""}
                                <Text text={e.text} ctx={ctx} />
                              </span>
                            ))}
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
