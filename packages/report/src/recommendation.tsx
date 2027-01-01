/** @jsxRuntime automatic */
/** @jsxImportSource react */
// One recommendation: the action, why, the scenario range and how to check it worked (report-schema §6).
import type { Recommendation } from "@agentic-analytics/schema";
import { formatFact } from "./format.ts";
import { ClaimView, type Ctx, factName, metricName, Text } from "./parts.tsx";
import { fillPlaceholders } from "./text.ts";

const COMPARATOR: Readonly<Record<string, string>> = { ">=": "is at least", "<=": "is at most", between: "is within reach of" };

export function RecommendationView({ r, ctx }: { r: Recommendation; ctx: Ctx }) {
  const low = ctx.facts.get(r.impact.low);
  const high = ctx.facts.get(r.impact.high);
  // Bar geometry is presentation only; the numbers shown are the facts themselves.
  // The axis runs from min(0, low) to max(0, high), so a range below zero (a scenario that loses money) is drawn
  // where it lies instead of collapsing to a sliver at 0.
  const lo = Math.min(0, low?.value ?? 0);
  const span = (Math.max(0, high?.value ?? 0) - lo) * 1.25 || 1;
  const left = (((low?.value ?? 0) - lo) / span) * 100;
  const width = Math.max(1, (((high?.value ?? 0) - (low?.value ?? 0)) / span) * 100);
  const zero = ((0 - lo) / span) * 100;
  const rangeText = low && high ? `${formatFact(low)} to ${formatFact(high)}` : "no range";
  return (
    <article id={r.id} className="panel rec">
      <h3>
        <Text text={r.action} ctx={ctx} />
      </h3>
      {r.rationale.map((c, i) => (
        <ClaimView key={i} claim={c} ctx={ctx} />
      ))}
      <div>
        <p>
          Expected impact on {metricName(r.impact.metric_id, ctx).toLowerCase()}: <Text text={`{{${r.impact.low}}}`} ctx={ctx} /> to{" "}
          <Text text={`{{${r.impact.high}}}`} ctx={ctx} /> <Text text={r.impact.horizon} ctx={ctx} />
        </p>
        <div className="range" role="img" aria-label={`Scenario estimate: ${rangeText}`}>
          <i className="zero" style={{ left: `${zero.toFixed(1)}%` }} />
          <div className="band" style={{ left: `${left.toFixed(1)}%`, width: `${width.toFixed(1)}%` }} />
        </div>
        <p className="hint">
          Scenario estimate ({r.impact.method}), not a forecast. Inputs:{" "}
          {r.impact.inputs.map((id, i) => (
            <span key={id}>
              {i ? ", " : ""}
              {inputName(id, ctx)} <Text text={`{{${id}}}`} ctx={ctx} />
            </span>
          ))}
        </p>
      </div>
      <dl className="kv">
        <dt>Because</dt>
        <dd>
          {r.because.map((b, i) => (
            <span key={b}>
              {i ? "; " : ""}
              <a href={`#${b}`}>{fillPlaceholders(ctx.findings.get(b)?.title ?? b, ctx.facts)}</a>
            </span>
          ))}
        </dd>
        <dt>How sure</dt>
        <dd>{r.confidence}</dd>
        <dt>Effort</dt>
        <dd>{r.effort}</dd>
        <dt>Risk</dt>
        <dd>
          <Text text={r.risk} ctx={ctx} />
        </dd>
        <dt>It worked if</dt>
        <dd>
          {metricName(r.check.metric_id, ctx)} {COMPARATOR[r.check.comparator]} <Text text={`{{${r.check.threshold}}}`} ctx={ctx} /> by{" "}
          {r.check.by}
        </dd>
        {r.not_advised ? (
          <>
            <dt>Not advised</dt>
            <dd>
              <Text text={r.not_advised} ctx={ctx} />
            </dd>
          </>
        ) : null}
      </dl>
    </article>
  );
}

function inputName(id: string, ctx: Ctx): string {
  const f = ctx.facts.get(id);
  return f ? factName(f, ctx) : id;
}
