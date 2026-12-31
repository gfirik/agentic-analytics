// Plain-text views of a verified report for chat-like doors (MCP, Telegram, the CLI): placeholders are filled with
// the formatted fact values, never with recomputed numbers. Interfaces §3–§4.
import { type Assumption, type Fact, FILE_NOT_READ_KINDS, type Report } from "@agentic-analytics/schema";
import { formatFact, plainPeriods, recommendationsNote } from "./format.ts";
import { leadText } from "./overview.tsx";

/** Replaces each `{{N…}}` with its fact's formatted value (an unknown id stays as written). */
export function fillPlaceholders(text: string, facts: ReadonlyMap<string, Fact> | readonly Fact[]): string {
  const byId = facts instanceof Map ? facts : new Map((facts as readonly Fact[]).map((f) => [f.id, f]));
  return plainPeriods(text).replace(/\{\{(N\d+)\}\}/g, (m, id: string) => {
    const f = byId.get(id);
    return f ? formatFact(f) : m;
  });
}

/** The one line a list of reports shows: how the lead metric moved, else the report's own headline. */
export function reportHeadline(report: Report): string {
  const facts = new Map(report.facts.map((f) => [f.id, f]));
  return (report.summary.no_numbers ? undefined : leadText(report, facts)) ?? fillPlaceholders(report.summary.headline, facts);
}

export interface SummaryOptions {
  readonly findings?: number;
  readonly recommendations?: number;
}

/**
 * The headline, the top findings (title and first claim, then a `  Note:` line for a seasonal caveat), the nominal-amounts
 * note once after the findings, the top recommendations and a notice when metrics were assumed rather than confirmed. Numbers are the report's facts.
 */
export function reportSummaryText(report: Report, o: SummaryOptions = {}): string {
  const facts = new Map(report.facts.map((f) => [f.id, f]));
  const fill = (t: string) => fillPlaceholders(t, facts);
  const lead = report.summary.no_numbers ? undefined : leadText(report, facts);
  // How sales moved, then the finding the report leads with (said below, when it is a finding's own title).
  const own = !lead || !report.findings.some((f) => f.title === report.summary.headline);
  const lines = [...(lead ? [lead] : []), ...(own ? [fill(report.summary.headline)] : []), ""];
  // A job that read no numbers names what it did read (file names and kinds only: a count would be a free numeral).
  if (report.summary.no_numbers) {
    const read = [...new Set(report.sources.filter((s) => !s.external).map((s) => `${s.file} (${s.kind})`))];
    lines.push(read.length ? `Read: ${read.join(", ")}` : "Read: nothing", "");
    // The question is what stands between the person and the numbers.
    if (report.summary.no_numbers === "files_not_added") lines.push(...report.open_questions.map((x) => fill(x.question)), "");
  }
  const findings = report.findings.slice(0, o.findings ?? 3);
  if (findings.length) lines.push("Findings:");
  for (const f of findings) {
    lines.push(`• ${fill(f.title)}`);
    const c = f.claims[0];
    if (c) lines.push(`  ${fill(c.text)}`);
    for (const a of caveatsOf(report, f.assumptions, "seasonal")) lines.push(`  Note: ${a.text}`);
  }
  // The nominal caveat is the same sentence for every finding that carries it, so it is said once, and only when a
  // listed finding carries it.
  const nominal = findings.flatMap((f) => caveatsOf(report, f.assumptions, "nominal"))[0];
  if (nominal) lines.push("", `Note: ${nominal.text}`);
  const recs = report.recommendations.slice(0, o.recommendations ?? 2);
  const note = recs.length ? undefined : recommendationsNote(report);
  if (recs.length) lines.push("", "Recommendations:");
  else if (note) lines.push("", "Recommendations:", note);
  for (const r of recs) {
    lines.push(`• ${fill(r.action)}`);
    lines.push(`  Expected impact: ${fill(`{{${r.impact.low}}}`)} to ${fill(`{{${r.impact.high}}}`)} ${r.impact.horizon}`);
  }
  // Files that were not read are the owner's to fix, so the summary names each one (one line per file).
  const skipped = report.data_quality.filter((i) => FILE_NOT_READ_KINDS.has(i.kind));
  if (skipped.length) lines.push("", "Files not read:");
  for (const i of skipped) lines.push(`• ${fill(i.description)}`);
  if (report.metrics.some((m) => m.status === "assumed"))
    lines.push("", "Note: some metric definitions were assumed, not confirmed. Check them in the report's Metrics section.");
  return lines.join("\n");
}

/** The finding's engine caveat assumptions of one kind (matched by the `caveat` field, not by wording). */
function caveatsOf(report: Report, ids: readonly string[], caveat: "nominal" | "seasonal"): Assumption[] {
  return report.assumptions.filter((a) => a.caveat === caveat && ids.includes(a.id));
}
