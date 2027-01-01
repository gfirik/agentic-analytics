/** @jsxRuntime automatic */
/** @jsxImportSource react */
// Pieces every report section shares: the render context and numbers as clickable facts (report-schema §6: clicking a
// number shows its computation). Formatting rounds for reading; the exact value stays in the fact.
import type { AssumptionCaveat, Citation, Claim, Fact, Finding, ReportMetric, Source } from "@agentic-analytics/schema";
import { formatFact, formatWords, plainPeriods, rowLabel } from "./format.ts";
import { plainLabel } from "./labels.ts";

export interface Ctx {
  readonly facts: Map<string, Fact>;
  readonly sources: Map<string, Source>;
  readonly metrics: Map<string, ReportMetric>;
  readonly findings: Map<string, Finding>;
  readonly assumptions: Map<string, string>;
  /** Assumption id → the engine caveat it states, when it is one. */
  readonly caveats: Map<string, AssumptionCaveat>;
  /** `${source_id}\u0000${quote}` → quote id used to highlight that passage in the evidence viewer. */
  readonly quoteIds: Map<string, string>;
}

export const metricName = (id: string, ctx: Ctx): string => ctx.metrics.get(id)?.label ?? id.replace(/_/g, " ");
export const factName = (f: Fact, ctx: Ctx): string => plainLabel(f, (id) => metricName(id, ctx));

interface NumProps {
  readonly id: string;
  readonly ctx: Ctx;
  /** A plus before a rise. */
  readonly signed?: boolean;
  /** Without its sign, where the words around it say which way it went. */
  readonly size?: boolean;
  /** Short and in words, for a title: "5.3 million". */
  readonly words?: boolean;
}

/** One fact as a clickable, formatted number. */
export function Num({ id, ctx, signed, size, words }: NumProps) {
  const f: Fact | undefined = ctx.facts.get(id);
  if (!f) return <span>[missing {id}]</span>;
  return (
    <button
      type="button"
      className="num"
      data-fact={f.id}
      aria-haspopup="dialog"
      title={`${factName(f, ctx)} — show how this was computed`}
    >
      {signed && f.value > 0 ? "+" : ""}
      {words ? formatWords(f) : formatFact(size ? { ...f, value: Math.abs(f.value) } : f)}
    </button>
  );
}

/** Model text with `{{N…}}` placeholders → text with clickable, formatted numbers. */
export function Text({ text, ctx }: { text: string; ctx: Ctx }) {
  // A bracket or a stop goes with its number: a line may break after a button, which would leave the mark alone.
  const parts = plainPeriods(text).split(/(\(?\{\{N\d+\}\}[).,;:]*)/);
  return (
    <>
      {parts.map((part, i) => {
        const m = /^(\(?)\{\{(N\d+)\}\}(.*)$/.exec(part);
        if (!m) return part;
        const num = <Num key={`${i}-${m[2]}`} id={m[2] ?? ""} ctx={ctx} />;
        if (!m[1] && !m[3]) return num;
        return (
          <span key={`${i}-${m[2]}`} className="nw">
            {m[1]}
            {num}
            {m[3]}
          </span>
        );
      })}
    </>
  );
}

export const quoteKey = (sourceId: string, quote: string) => `${sourceId}\u0000${quote}`;

export function citationLabel(c: Citation, ctx: Ctx): string {
  const s = ctx.sources.get(c.source_id);
  if (!s) return c.source_id;
  const loc = s.locator;
  if (s.kind === "web" && "url" in loc) return `web · ${new URL(loc.url).hostname}`;
  if ("table_id" in loc) {
    const where = c.rows?.length ? rowLabel(c.rows) : (c.cells?.join(",") ?? loc.range);
    return `${s.file} · ${loc.sheet ? `${loc.sheet} ` : ""}${where}`;
  }
  if ("char_start" in loc) return `${s.file}${loc.page ? ` p.${loc.page}` : loc.section && s.kind !== "email" ? ` § ${loc.section}` : ""}`;
  return s.file;
}

export function citeData(c: Citation, ctx: Ctx) {
  return {
    label: citationLabel(c, ctx),
    source: c.source_id,
    ...(c.rows?.length ? { rows: c.rows.join(",") } : {}),
    ...(c.cells?.length ? { cells: c.cells.join(",") } : {}),
    ...(c.quote ? { q: ctx.quoteIds.get(quoteKey(c.source_id, c.quote)) } : {}),
  };
}

function Cite({ c, ctx }: { c: Citation; ctx: Ctx }) {
  const d = citeData(c, ctx);
  const external = ctx.sources.get(c.source_id)?.external ?? false;
  return (
    <button
      type="button"
      className="cite"
      title={d.label}
      aria-pressed="false"
      data-source={d.source}
      data-rows={d.rows}
      data-cells={d.cells}
      data-q={d.q}
    >
      {d.label}
      {external ? <span className="ext">External</span> : null}
    </button>
  );
}

export function Chips({ citations, ctx }: { citations: readonly Citation[]; ctx: Ctx }) {
  if (!citations.length) return null;
  return (
    <div className="chips">
      {citations.map((c, i) => (
        <Cite key={`${c.source_id}-${i}`} c={c} ctx={ctx} />
      ))}
    </div>
  );
}

/** How far a stated reason can be trusted. A measured change (`observed`) is a plain fact and needs no mark. */
const GRADE_LABEL: Record<string, string> = {
  correlated: "happened together, not proven",
  document_supported: "from your documents",
  intervention_supported: "after an action you took",
};

/** A sentence under its title, without the words the title just said. */
export const afterTitle = (title: string, text: string): string => (text.startsWith(`${title}. `) ? text.slice(title.length + 2) : text);

export function ClaimView({ claim, ctx }: { claim: Claim; ctx: Ctx }) {
  return (
    <div className="claim">
      <p>
        <Text text={claim.text} ctx={ctx} />
        {claim.causal_grade && GRADE_LABEL[claim.causal_grade] ? <span className="grade">{GRADE_LABEL[claim.causal_grade]}</span> : null}
      </p>
      <Chips citations={claim.citations} ctx={ctx} />
    </div>
  );
}
