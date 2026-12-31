/** @jsxRuntime automatic */
/** @jsxImportSource react */
// report.json → one self-contained report.html (docs/specs/report-schema.md §6).
// Server-side React only: no hydration, no external requests, inline CSS and a small inline script.
// The pragmas above select the automatic JSX runtime wherever this file is compiled: the CLI runs it through tsx
// from the repo root, where no tsconfig sets `jsx` (without them RENDER failed with "React is not defined").
import { createHash } from "node:crypto";
import { type Citation, type Claim, PARTIAL_PERIOD_NOTE, type Report } from "@agentic-analytics/schema";
import { renderToStaticMarkup } from "react-dom/server";
import { Appendix, DataQualityWarning, OpenQuestionsView } from "./appendix.tsx";
import { CLIENT_SCRIPT } from "./client-script.ts";
import { EvidenceView } from "./evidence.tsx";
import { FindingView } from "./finding.tsx";
import { FONT_CSS } from "./font.gen.ts";
import { formatExact, formatFact, formatPeriod, metricLine, recommendationsNote } from "./format.ts";
import { Files, Hero, LargestFalls, leadOf, Movers } from "./overview.tsx";
import { afterTitle, ClaimView, type Ctx, citeData, factName, quoteKey, Text } from "./parts.tsx";
import { RecommendationView } from "./recommendation.tsx";
import { ConcentrationView, ScorecardView } from "./sections.tsx";
import { STYLES } from "./styles.ts";
import { fillPlaceholders } from "./text.ts";

/** A report that read no numbers has no period to show, whatever dates profiling saw (report-schema §1). */
/** The months the report is about: a price list from years before the first sale does not make it longer. */
export function reportPeriod(r: Report): string {
  if (r.summary.no_numbers) return "no period";
  const series = r.scorecard?.rows.find((x) => x.metric_id === r.overview?.metric_id)?.series ?? [];
  // A series of the greatest length may have more before it (analysis `BAND_PERIODS`).
  const first = series.length < 36 ? series[0]?.period : undefined;
  return formatPeriod(first && first > r.period.from ? first : r.period.from, r.period.to);
}

function allCitations(r: Report): Citation[] {
  const claims: Claim[] = [...r.summary.bullets, ...r.findings.flatMap((f) => f.claims), ...r.recommendations.flatMap((x) => x.rationale)];
  return [...claims.flatMap((c) => c.citations), ...r.facts.flatMap((f) => f.citations), ...r.data_quality.flatMap((q) => q.citations)];
}

export function buildCtx(r: Report): Ctx {
  const quoteIds = new Map<string, string>();
  for (const c of allCitations(r)) {
    if (c.quote && !quoteIds.has(quoteKey(c.source_id, c.quote))) quoteIds.set(quoteKey(c.source_id, c.quote), `q${quoteIds.size + 1}`);
  }
  return {
    facts: new Map(r.facts.map((f) => [f.id, f])),
    sources: new Map(r.sources.map((s) => [s.id, s])),
    metrics: new Map(r.metrics.map((m) => [m.id, m])),
    findings: new Map(r.findings.map((f) => [f.id, f])),
    assumptions: new Map(r.assumptions.map((a) => [a.id, a.text])),
    caveats: new Map(r.assumptions.flatMap((a) => (a.caveat ? [[a.id, a.caveat] as const] : []))),
    quoteIds,
  };
}

const isPart = (a: Report["assumptions"][number]) => a.text === PARTIAL_PERIOD_NOTE;

/** The months covered, the files behind them, and a last month that is missing: what a reader checks first. */
function Coverage({ report }: { report: Report }) {
  const files = [...new Set(report.sources.filter((s) => s.kind === "table").map((s) => s.file))];
  const from = files.length > 2 ? `${files[0]} and ${files.length - 1} more files` : files.join(" and ");
  const part = report.summary.no_numbers ? undefined : report.assumptions.find(isPart);
  return (
    <div className="covers">
      {report.summary.no_numbers ? null : (
        <p>
          {reportPeriod(report)}
          {from ? `, from ${from}` : ""}
        </p>
      )}
      {part ? <p>{part.text}</p> : null}
      {report.objective.source === "user" ? <p>You asked: {report.objective.text}</p> : null}
    </div>
  );
}

const Check = ({ ok }: { ok: boolean }) => (
  <svg className="check" viewBox="0 0 16 16" aria-hidden="true">
    <path d={ok ? "M3 8.5l3.2 3.2L13 5" : "M4 4l8 8M12 4l-8 8"} />
  </svg>
);

function Summary({ report, ctx }: { report: Report; ctx: Ctx }) {
  // Most summary bullets repeat a finding's sentence: those become a link to it, so nothing is said twice.
  const home = new Map(report.findings.flatMap((f) => f.claims.map((c) => [c.text, f] as const)));
  const linked = new Set(report.summary.bullets.flatMap((b) => home.get(b.text)?.id ?? []));
  const own = report.summary.bullets.filter((b) => !home.has(b.text));
  // The headline is often the first finding's title: its amounts follow it at once, and the list holds the others.
  const top = report.findings.find((f) => linked.has(f.id) && f.title === report.summary.headline);
  const others = report.findings.filter((f) => linked.has(f.id) && f !== top);
  return (
    <>
      {top?.claims[0] ? (
        <p className="lead">
          <Text text={afterTitle(top.title, top.claims[0].text)} ctx={ctx} />
        </p>
      ) : null}
      {own.length ? (
        <div className="bullets">
          {own.map((c, i) => (
            <ClaimView key={i} claim={c} ctx={ctx} />
          ))}
        </div>
      ) : null}
      {others.length ? (
        <ul className="toc">
          {others.map((f) => (
            <li key={f.id}>
              {/* Numbers as text: a button can't sit in a link. */}
              <a href={`#${f.id}`}>{fillPlaceholders(f.title, ctx.facts)}</a>
              {/* How much, right away: a title has no amount in it. */}
              {f.claims[0] ? <span className="how-much">{fillPlaceholders(afterTitle(f.title, f.claims[0].text), ctx.facts)}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function ReportPage({ report, ctx }: { report: Report; ctx: Ctx }) {
  const v = report.verification;
  const recNote = recommendationsNote(report);
  // Without a model there is nothing to say under "What to do next"; the note goes with what would add to the report.
  const noModel = report.recommendations_note === "no_model" && !report.recommendations.length;
  const verifiedOk = v.numbers_mismatched === 0 && v.rederivation_mismatches === 0;
  const lead = leadOf(report, ctx.facts);
  // With the overview above, the findings follow at once; the headline is said only when it is a sentence of its own.
  const headline = !lead || !report.findings.some((f) => f.title === report.summary.headline);
  // The same sentence for every finding that compares money, so it is said once, under all of them.
  const nominal = report.assumptions.find((a) => a.caveat === "nominal" && a.affects.length);
  return (
    <>
      <header className="hero">
        <div className="bar">
          <Coverage report={report} />
          <button type="button" className="print" data-print="">
            Print or save as PDF
          </button>
        </div>
        {lead ? (
          <Hero lead={lead} report={report} ctx={ctx}>
            {headline ? (
              <p>
                <Text text={report.summary.headline} ctx={ctx} />
              </p>
            ) : null}
          </Hero>
        ) : (
          <div className="say">
            <h1>
              <Text text={report.summary.headline} ctx={ctx} />
            </h1>
            <Summary report={report} ctx={ctx} />
          </div>
        )}
      </header>
      <div className="wrap">
        <main>
          <DataQualityWarning report={report} ctx={ctx} />
          {lead ? <Movers overview={lead.overview} grain={report.period.grain} ctx={ctx} /> : null}
          {lead ? <Files overview={lead.overview} report={report} ctx={ctx} /> : null}
          {v.numbers_checked ? (
            <p className={`checked ${verifiedOk ? "ok" : "warn"}`}>
              <Check ok={verifiedOk} />
              <span>
                {verifiedOk
                  ? `All ${v.numbers_checked} numbers recomputed from your files.`
                  : `${v.numbers_mismatched + v.rederivation_mismatches} of ${v.numbers_checked} numbers did not match your files.`}{" "}
                <span className="muted hint-click">Click any number to see how it was worked out.</span>
              </span>
            </p>
          ) : null}

          {report.scorecard?.rows.length ? <ScorecardView scorecard={report.scorecard} told={lead?.overview.metric_id} ctx={ctx} /> : null}

          {report.findings.length ? (
            <section aria-labelledby="findings">
              <h2 id="findings">What changed</h2>
              {lead ? <LargestFalls overview={lead.overview} findings={report.findings} ctx={ctx} /> : null}
              {report.findings.map((f) => (
                <FindingView key={f.id} f={f} scorecard={report.scorecard} ctx={ctx} />
              ))}
              {nominal ? <p className="hint">{nominal.text}</p> : null}
            </section>
          ) : null}

          {report.recommendations.length || (recNote && !noModel) ? (
            <section aria-labelledby="recs">
              <h2 id="recs">What to do next</h2>
              {report.recommendations.map((r) => (
                <RecommendationView key={r.id} r={r} ctx={ctx} />
              ))}
              {report.recommendations.length === 0 ? <p className="muted">{recNote}</p> : null}
            </section>
          ) : null}

          {report.concentration?.length ? (
            <ConcentrationView
              entries={report.concentration}
              at={{ latest: report.scorecard?.period ?? report.period.to, grain: report.period.grain }}
              ctx={ctx}
            />
          ) : null}

          <OpenQuestionsView report={report} ctx={ctx} noModel={noModel} />
          <Appendix report={report} ctx={ctx} />
        </main>

        <aside id="aa-evidence" className="evidence panel" aria-labelledby="evidence" hidden>
          <h2 id="evidence">Where this comes from</h2>
          <p id="aa-ev-note" className="hint" hidden />
          {(report.evidence ?? []).map((e) => (
            <EvidenceView key={e.source_id} e={e} ctx={ctx} />
          ))}
          <button type="button" id="aa-ev-back" className="close" hidden>
            Back to where you were
          </button>
        </aside>

        <div
          id="aa-fact-panel"
          className="panel fact-panel"
          role="dialog"
          aria-modal="false"
          aria-label="How this number was worked out"
          hidden
        >
          <button type="button" className="close" data-close="">
            Close
          </button>
          <div className="fp-body" />
        </div>
        <div id="aa-tip" className="tip" aria-hidden="true" hidden />
      </div>
    </>
  );
}

/** The script's data. Many facts share one SQL text or metric line, so each is stored once and named by its index. */
function clientData(report: Report, ctx: Ctx) {
  const texts: string[] = [];
  const seen = new Map<string, number>();
  const share = (t: string | undefined): number | undefined => {
    if (t === undefined) return undefined;
    const at = seen.get(t) ?? texts.push(t) - 1;
    seen.set(t, at);
    return at;
  };
  return {
    facts: report.facts.map((f) => {
      const m = f.metric_id ? ctx.metrics.get(f.metric_id) : undefined;
      const { sql, ...computation } = f.computation;
      return {
        id: f.id,
        name: factName(f, ctx),
        label: f.label,
        display: formatFact(f),
        exact: formatExact(f),
        verified: f.verified,
        computation,
        sql: share(sql),
        metric: share(m ? metricLine(m) : undefined),
        cites: f.citations.map((c) => citeData(c, ctx)),
      };
    }),
    texts,
  };
}

/** Only the page's own script may run, and nothing may be loaded: the file is opened from disks and chats. */
const CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  `script-src 'sha256-${createHash("sha256").update(CLIENT_SCRIPT).digest("base64")}'`,
  "img-src data:",
  "font-src data:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const LINE_SEP = String.fromCharCode(0x2028);
const PARA_SEP = String.fromCharCode(0x2029);

/** JSON safe to embed inside a <script> element. */
function scriptJson(value: unknown): string {
  // U+2028/U+2029 are valid in JSON but end a line in older JS parsers.
  return JSON.stringify(value).replace(/</g, "\\u003c").replaceAll(LINE_SEP, "\\u2028").replaceAll(PARA_SEP, "\\u2029");
}

export function renderReportHtml(report: Report): string {
  const ctx = buildCtx(report);
  const title = `What changed in your business · ${reportPeriod(report)}`;
  const body = renderToStaticMarkup(<ReportPage report={report} ctx={ctx} />);
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
    `<meta name="generator" content="agentic-analytics ${escapeHtml(report.engine.version)}">`,
    `<title>${escapeHtml(title)}</title>`,
    `<style>${FONT_CSS}${STYLES}</style>`,
    // Without the script no citation can open its source, so every source is shown.
    "<noscript><style>.ev[hidden],.evidence[hidden]{display:grid!important}.hint-click{display:none}</style></noscript>",
    "</head><body>",
    body,
    `<script id="aa-data" type="application/json">${scriptJson(clientData(report, ctx))}</script>`,
    `<script>${CLIENT_SCRIPT}</script>`,
    "</body></html>",
    "",
  ].join("\n");
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
