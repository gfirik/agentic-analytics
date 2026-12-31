// Follow-up questions (interfaces §1 `POST /v1/jobs/{id}/ask`): the planner answers from a verified report only,
// as claims with fact placeholders. It names the report claims each answer rests on and code copies their
// citations and causal grade, so the model never writes a citation. The caller verifies the claims with the same
// passes as the report (agent-and-verifier §7) before showing them.
import type { ModelClient } from "@agentic-analytics/models";
import { type Claim, findFreeNumerals, placeholders, type Report } from "@agentic-analytics/schema";
import { z } from "zod";
import { data, renderPrompt } from "./prompts.ts";
import { withheld } from "./withhold.ts";

type Grade = NonNullable<Claim["causal_grade"]>;
const GRADES: readonly Grade[] = ["observed", "correlated", "document_supported", "intervention_supported"];

export interface AskDraft {
  /** Unverified claims; verify before showing them. */
  readonly claims: Claim[];
  /** The model's note when the report does not cover the question. */
  readonly notCovered?: string;
}

/** Facts sent for one question at most: a report holds hundreds, and a free model takes a few thousand tokens a minute. */
const MAX_FACTS = 90;

/** The facts a question can be about: those the report's text and overview use, then those whose label shares its words. */
export function factsFor(question: string, report: Report): Report["facts"] {
  const used = new Set<string>([
    ...placeholders(report.summary.headline),
    ...report.findings.flatMap((f) => f.claims.flatMap((c) => c.facts)),
    ...report.recommendations.flatMap((r) => r.rationale.flatMap((c) => c.facts)),
    ...(report.scorecard?.rows ?? []).map((r) => r.value),
    ...(report.overview?.total ? [report.overview.total] : []),
    ...(report.overview?.by ?? []).flatMap((d) => d.members.flatMap((m) => [m.after, m.before ?? "", m.change ?? ""])),
    ...(report.overview?.call ?? []).flatMap((c) => [c.now, c.usual]),
  ]);
  const words = question
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 2);
  const score = (label: string) => words.filter((w) => label.includes(w)).length;
  return report.facts
    .map((f, i) => ({ f, i, rank: (used.has(f.id) ? 1 : 0) + 2 * score(f.label.toLowerCase()) }))
    .filter((x) => x.rank > 0)
    .sort((a, b) => b.rank - a.rank || a.i - b.i)
    .slice(0, MAX_FACTS)
    .map((x) => x.f);
}

/** Report claims addressable as "F1#0" / "R2#1". */
export function reportClaims(report: Report): Map<string, Claim> {
  const m = new Map<string, Claim>();
  for (const f of report.findings) for (const [i, c] of f.claims.entries()) m.set(`${f.id}#${i}`, c);
  for (const r of report.recommendations) for (const [i, c] of r.rationale.entries()) m.set(`${r.id}#${i}`, c);
  return m;
}

export async function answerQuestion(model: ModelClient, question: string, report: Report): Promise<AskDraft> {
  const claims = reportClaims(report);
  const facts = new Set(report.facts.map((f) => f.id));
  const Answer = z.object({
    claims: z
      .array(
        z.object({
          text: z
            .string()
            .min(3)
            .max(600)
            .refine(
              (t) => findFreeNumerals(t).length === 0,
              "numbers only as {{N…}} placeholders; no other digits except dates (2026-04, March 2026, 2025-Q4; never a bare year)",
            )
            .refine((t) => placeholders(t).every((id) => facts.has(id)), "use only fact placeholders that appear in the report"),
          facts: z.array(z.string()),
          from: z.array(z.string()).min(1),
        }),
      )
      .max(6),
    not_covered: z.string().max(300).optional(),
  });
  const { object } = await model.generateObject({
    role: "planner",
    schema: Answer,
    system: renderPrompt("ask", {
      question: data(question),
      report: data({
        // The report's text quotes members from the data: screened on its way to the planner (withhold.ts).
        headline: withheld(report.summary.headline),
        facts: factsFor(question, report).map((f) => ({ id: f.id, label: withheld(f.label), value: f.value, unit: f.unit })),
        claims: [...claims].map(([ref, c]) => ({ ref, text: withheld(c.text), grade: c.causal_grade ?? "observed" })),
        findings: report.findings.map((f) => ({ id: f.id, title: withheld(f.title) })),
        recommendations: report.recommendations.map((r) => ({ id: r.id, action: withheld(r.action) })),
      }),
    }),
    prompt: "Answer the question.",
  });
  const out: Claim[] = [];
  for (const a of object.claims) {
    const base = a.from.map((ref) => claims.get(ref)).filter((c): c is Claim => c !== undefined);
    // A claim resting on nothing in the report is not an answer; the verifier would drop it anyway.
    if (!base.length) continue;
    const grade = GRADES[Math.min(...base.map((c) => GRADES.indexOf(c.causal_grade ?? "observed")))] ?? "observed";
    const cites = new Map(base.flatMap((c) => c.citations).map((c) => [JSON.stringify(c), c]));
    out.push({
      text: a.text,
      facts: [...new Set([...a.facts.filter((id) => facts.has(id)), ...placeholders(a.text)])],
      citations: [...cites.values()],
      causal_grade: grade,
      verified: false,
    });
  }
  return { claims: out, ...(object.not_covered ? { notCovered: object.not_covered } : {}) };
}
