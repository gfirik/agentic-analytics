/** @jsxRuntime automatic */
/** @jsxImportSource react */
// Everything behind the findings: data-quality notes, open questions, and how the report was made (report-schema §6).
import type { Report, Source } from "@agentic-analytics/schema";
import { issueName } from "./labels.ts";
import { Chips, type Ctx, Text } from "./parts.tsx";
import { NotRunView, SemanticsView } from "./sections.tsx";

interface Props {
  readonly report: Report;
  readonly ctx: Ctx;
}

function sourceLocation(s: Source): string {
  const l = s.locator;
  if ("url" in l) return `${l.title} — ${l.url} (fetched ${l.fetched_at})`;
  if ("table_id" in l) return `${l.sheet ? `sheet ${l.sheet}, ` : ""}range ${l.range} (${l.table_id})`;
  return `${l.page ? `page ${l.page}, ` : ""}${l.section ? `${l.section}, ` : ""}chars ${l.char_start}–${l.char_end}`;
}

const isHigh = (q: Report["data_quality"][number]) => q.severity === "high";

function Issues({ issues, ctx }: { issues: Report["data_quality"]; ctx: Ctx }) {
  return issues.map((q) => (
    <div key={q.id} className="claim">
      <p>
        <b>{issueName(q.kind)}.</b> <Text text={q.description} ctx={ctx} />
      </p>
      <Chips citations={q.citations} ctx={ctx} />
    </div>
  ));
}

/** The issues that can change a conclusion: shown before anything else. */
export function DataQualityWarning({ report, ctx }: Props) {
  // With no numbers to show, what went wrong with each file is the report.
  const none = report.summary.no_numbers !== undefined;
  const high = none ? report.data_quality : report.data_quality.filter(isHigh);
  return high.length ? (
    <section aria-labelledby="dq" className="banner">
      <h2 id="dq">{none ? "What happened with your files" : "Check your data first"}</h2>
      <Issues issues={high} ctx={ctx} />
    </section>
  ) : null;
}

function DataQualityNotes({ report, ctx }: Props) {
  const notes = report.summary.no_numbers === undefined ? report.data_quality.filter((q) => !isHigh(q)) : [];
  return notes.length ? (
    <section aria-labelledby="dq-notes">
      <h2 id="dq-notes">Notes on your data</h2>
      <Issues issues={notes} ctx={ctx} />
    </section>
  ) : null;
}

export function OpenQuestionsView({ report, ctx, noModel }: Props & { noModel: boolean }) {
  if (!report.open_questions.length && !noModel) return null;
  return (
    <section aria-labelledby="oq">
      <h2 id="oq">What would make this report better</h2>
      <div className="list">
        {report.open_questions.map((q) => (
          <div key={q.id} className="panel">
            <p>
              <b>
                <Text text={q.question} ctx={ctx} />
              </b>
            </p>
            <p className="muted">
              <Text text={q.why_it_matters} ctx={ctx} />
              {q.would_change.length ? ` Would change: ${q.would_change.join(", ")}.` : ""}
            </p>
          </div>
        ))}
        {noModel ? (
          <div className="panel">
            <p>
              <b>Connect an AI model</b>
            </p>
            <p className="muted">
              It adds likely reasons and ideas for what to do next. The numbers are worked out without one either way. The guide's first
              page shows how, for free.
            </p>
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** How the report was made: closed until asked for, so a reader meets the findings first. */
export function Appendix({ report, ctx }: Props) {
  const v = report.verification;
  return (
    <details className="made">
      <summary>How this report was made</summary>
      <div className="made-body">
        <DataQualityNotes report={report} ctx={ctx} />
        {report.analyses_not_run?.length ? <NotRunView entries={report.analyses_not_run} /> : null}
        {report.assumptions.length ? (
          <section aria-labelledby="assumptions">
            <h2 id="assumptions">What was assumed</h2>
            <ul>
              {report.assumptions.map((a) => (
                <li key={a.id}>
                  <span className="mono">{a.id}</span> <Text text={a.text} ctx={ctx} />{" "}
                  {a.affects.length ? <span className="muted">Affects {a.affects.join(", ")}.</span> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {report.metrics.length ? (
          <section aria-labelledby="metrics">
            <h2 id="metrics">How each number is defined</h2>
            <div className="list">
              {report.metrics.map((m) => (
                <div key={m.id} className="panel">
                  <p>
                    <b>{m.label}</b> <span className={`tag ${m.status === "confirmed" ? "ok" : "warn"}`}>{m.status}</span>
                  </p>
                  <p>{m.plain}</p>
                  <details className="src">
                    <summary className="hint">SQL</summary>
                    <pre className="doc">{m.sql}</pre>
                  </details>
                </div>
              ))}
            </div>
          </section>
        ) : null}
        {report.roles?.length || report.table_kinds?.length ? <SemanticsView report={report} ctx={ctx} /> : null}
        <section aria-labelledby="sources">
          <h2 id="sources">Your files</h2>
          <ul>
            {report.sources.map((s) => (
              <li key={s.id}>
                <span className="mono">{s.id}</span> {s.file} <span className="muted">({s.kind})</span>
                {s.external ? <span className="ext">External</span> : null} — <span className="muted">{sourceLocation(s)}</span>{" "}
                <span className="mono muted">sha256 {s.sha256.slice(0, 12)}…</span>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="verification">
          <h2 id="verification">Checks</h2>
          <div className="verify-grid">
            <div className="stat">
              <b>
                {v.numbers_checked - v.numbers_mismatched}/{v.numbers_checked}
              </b>
              numbers re-checked against their SQL
            </div>
            {v.rederived_metrics ? (
              <div className="stat">
                <b>
                  {v.rederived_metrics - v.rederivation_mismatches}/{v.rederived_metrics}
                </b>
                metrics re-derived independently
              </div>
            ) : null}
            <div className="stat">
              <b>{v.definition_violations}</b>definition violations
            </div>
            {v.citations_checked ? (
              <div className="stat">
                <b>
                  {v.citations_checked - v.citations_unsupported}/{v.citations_checked}
                </b>
                citations supported
              </div>
            ) : null}
          </div>
          {v.claims_dropped.length || v.claims_downgraded.length ? (
            <ul className="reasons">
              {v.claims_dropped.map((d) => (
                <li key={d.claim}>
                  Dropped: “{d.claim}” — {d.reason}
                </li>
              ))}
              {v.claims_downgraded.map((d) => (
                <li key={d.claim}>
                  Downgraded {d.from} → {d.to}: “{d.claim}” — {d.reason}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      </div>
    </details>
  );
}
