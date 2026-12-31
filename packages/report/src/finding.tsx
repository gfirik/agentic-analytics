/** @jsxRuntime automatic */
/** @jsxImportSource react */
// One finding: what changed, its chart, what drove it, and how sure the engine is (report-schema §6).
import type { FactSeries, Finding, Report } from "@agentic-analytics/schema";
import { assumesOrder } from "./caveats.ts";
import { chartPoints, DriverBar, TrendChart } from "./charts/charts.tsx";
import { ClaimView, type Ctx, factName, Text } from "./parts.tsx";

/** The finding's own series, or its metric's from the scorecard when the finding compares points of that series. */
function seriesOf(f: Finding, scorecard: Report["scorecard"]): FactSeries | undefined {
  if (f.series) return f.series;
  const compared = new Set(f.claims[0]?.facts);
  return scorecard?.rows.find((r) => r.series?.some((s) => compared.has(s.fact)))?.series;
}

function FindingChart({ f, scorecard, ctx }: { f: Finding; scorecard: Report["scorecard"]; ctx: Ctx }) {
  const points = chartPoints(seriesOf(f, scorecard), ctx);
  const first = points?.[0];
  if (!points || !first) return null;
  // The point's plain name without its period: "Revenue", "Revenue for Green Leaf Bakery".
  const label = factName(first.fact, ctx).replace(/, [^,]*$/, "");
  // The claim names the two values it compares first (before, after); any later one is where the metric stands now.
  // Of those two, the ones the chart reaches are marked: an older one is never stood in for by a later value.
  const onLine = new Set(points.map((p) => p.fact.id));
  const compared = (f.claims[0]?.facts ?? []).slice(0, 2).filter((id) => onLine.has(id));
  return <TrendChart points={points} label={label} marks={new Set(compared)} ctx={ctx} />;
}

function Drivers({ f, ctx }: { f: Finding; ctx: Ctx }) {
  const drivers = f.drivers ?? [];
  if (!drivers.length) return null;
  const value = (id: string) => ctx.facts.get(id)?.value ?? 0;
  const total = f.drivers_total ? value(f.drivers_total) : undefined;
  // Bar length only: the remainder is not a fact, so its row says what it is and shows no number.
  const rest = total === undefined ? 0 : total - drivers.reduce((a, d) => a + value(d.fact), 0);
  const showRest = total !== undefined && Math.abs(rest) > Math.abs(total) * 0.02;
  const max = Math.max(...drivers.map((d) => Math.abs(value(d.fact))), showRest ? Math.abs(rest) : 0);
  return (
    <div className="grid">
      <table className="drivers">
        <caption>What drove the change</caption>
        <thead>
          <tr>
            <th scope="col">Driver</th>
            <th scope="col" className="barcol">
              Fall · rise
            </th>
            <th scope="col">Change</th>
            <th scope="col">Share of change</th>
          </tr>
        </thead>
        <tbody>
          {drivers.map((d) => (
            <tr key={d.label}>
              <th scope="row">
                <Text text={d.label} ctx={ctx} />
              </th>
              <td className="barcol">
                <DriverBar value={value(d.fact)} max={max} />
              </td>
              <td>
                <Text text={`{{${d.fact}}}`} ctx={ctx} />
              </td>
              <td>
                <Text text={`{{${d.share_of_change}}}`} ctx={ctx} />
              </td>
            </tr>
          ))}
          {showRest ? (
            <tr className="muted">
              <th scope="row">Everything else</th>
              <td className="barcol">
                <DriverBar value={rest} max={max} />
              </td>
              <td colSpan={2}>the rest of the total</td>
            </tr>
          ) : null}
        </tbody>
        {f.drivers_total ? (
          <tfoot>
            <tr>
              <th scope="row">Total change</th>
              <td className="barcol" />
              <td>
                <Text text={`{{${f.drivers_total}}}`} ctx={ctx} />
              </td>
              <td />
            </tr>
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}

const KIND: Record<Finding["type"], string> = {
  regression: "Getting worse",
  improvement: "Getting better",
  trend_break: "A lasting change",
  anomaly: "Out of the ordinary",
  concentration_risk: "Depends on a few",
  benchmark_gap: "Compared with others",
  data_quality: "A problem in the data",
};

export function FindingView({ f, scorecard, ctx }: { f: Finding; scorecard: Report["scorecard"]; ctx: Ctx }) {
  const assumes = assumesOrder(f.assumptions, ctx.caveats);
  const caveats = assumes.filter((a) => ctx.caveats.has(a));
  const others = assumes.filter((a) => !ctx.caveats.has(a));
  const [lead, ...rest] = f.claims;
  return (
    <article id={f.id} className={`panel finding sev-${f.severity} ${f.type}`}>
      <span className="kind">
        {f.id} · {KIND[f.type]} · {f.confidence} confidence
      </span>
      <h3>
        <Text text={f.title} ctx={ctx} />
      </h3>
      {lead ? <ClaimView claim={lead} ctx={ctx} /> : null}
      <FindingChart f={f} scorecard={scorecard} ctx={ctx} />
      <Drivers f={f} ctx={ctx} />
      {rest.map((c, i) => (
        <ClaimView key={i} claim={c} ctx={ctx} />
      ))}
      {caveats.map((a) => (
        <p key={a} className="note">
          {ctx.assumptions.get(a)}
        </p>
      ))}
      <details>
        <summary className="hint">Why {f.confidence} confidence, and what this assumes</summary>
        <dl className="kv">
          {f.confidence_reasons.length ? (
            <>
              <dt>Confidence</dt>
              <dd>
                <ul className="reasons">
                  {f.confidence_reasons.map((r) => (
                    <li key={r}>
                      <Text text={r} ctx={ctx} />
                    </li>
                  ))}
                </ul>
              </dd>
            </>
          ) : null}
          {others.length ? (
            <>
              <dt>Assumes</dt>
              <dd>
                <ul className="reasons">
                  {others.map((a) => (
                    <li key={a}>
                      <Text text={ctx.assumptions.get(a) ?? a} ctx={ctx} />
                    </li>
                  ))}
                </ul>
              </dd>
            </>
          ) : null}
          <dt>Method</dt>
          <dd className="mono">{f.method}</dd>
        </dl>
      </details>
    </article>
  );
}
