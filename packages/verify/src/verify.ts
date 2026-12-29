// The verifier (agent-and-verifier §7): passes V1–V8 over the draft, then the failure policy.
// - V2/V3 mismatches are engine bugs: the job fails with a diagnostic, nothing ships.
// - A claim failing V1, V4, V5 or V8 is dropped; V6 rewrites causal wording to correlational.
// - Cascade: a finding with no claims left is dropped, a recommendation without a surviving finding is dropped.
// - Every check is a row in the `verification` table; drops and downgrades are listed in the report.

import { codeTitle, data, flat, GRADE_RANK, q, renderPrompt, statesDecemberStep } from "@agentic-analytics/agent";
import { externalFacts, readFacts } from "@agentic-analytics/analysis";
import { type Catalog, compileMetric, compileMetricRows, type Grain, runMetric } from "@agentic-analytics/metrics";
import { type ModelClient, ModelError } from "@agentic-analytics/models";
import {
  type Assumption,
  type Claim,
  checkReportIntegrity,
  type Fact,
  type Finding,
  findFreeNumerals,
  type MetricDef,
  periodYears,
  placeholders,
  type Recommendation,
  type Report,
  screen,
} from "@agentic-analytics/schema";
import { ident, type Sql, sql, tableName, type Workspace } from "@agentic-analytics/store";
import { z } from "zod";
import { isCausal, rewriteCorrelational } from "./causal.ts";
import { dataNames, parseMeasured, quotedSpans } from "./labels.ts";
import { lexiconProblem } from "./lexicon.ts";
import { costRoleMetrics, marginClaimProblem, marginFactProblem } from "./margin-check.ts";
import { meaningProblem, numberWord, withoutNames } from "./meaning.ts";
import { type Recomputed, recomputeFacts, same, VerifyError } from "./recompute.ts";
import { checkNotRun, verifyMaterial } from "./sections-check.ts";
import { FALL_WORDS, RISE_WORDS, unsupportedWords } from "./supported.ts";

export interface VerifyContext {
  readonly ws: Workspace;
  readonly defs: readonly MetricDef[];
  readonly catalog: Catalog;
  readonly grain: Grain;
  /** Last day of the data: a recommendation's check date must come after it. */
  readonly periodEnd: string;
  /** The judge role (V5 entailment); without it the judge step is skipped and counted as such. */
  readonly judge?: ModelClient;
}

export interface CheckRow {
  readonly check: "V1" | "V2" | "V3" | "V4" | "V5" | "V6" | "V7" | "V8";
  readonly passed: boolean;
  readonly fact?: string;
  readonly claim?: string;
  /** Where the claim sits ("finding F1", "recommendation R2"); stored as the check's claim reference. */
  readonly where?: string;
  readonly detail: string;
}

export interface VerifyResult {
  readonly report: Report;
  readonly checks: CheckRow[];
}

/** V4 for money: a fact states the currency and scale of the metric it measures (report-schema §3); a mismatch would misstate the unit. */
export function moneyUnitProblem(f: Fact, def: MetricDef): string | undefined {
  if (f.unit !== "currency") return undefined;
  if (def.currency && f.currency && f.currency !== def.currency)
    return `fact ${f.id} is in ${f.currency}, ${def.id} is defined in ${def.currency}`;
  if (f.scale !== def.scale) return `fact ${f.id} is in ${f.scale ?? "plain"} units, ${def.id} is defined in ${def.scale ?? "plain"} units`;
  return undefined;
}

const UNIT: Record<string, string> = { currency: "currency", percent: "percent", count: "count", ratio: "ratio", days: "days" };

/** A source id that names a table. */
const TABLE_ID = /^T\d+$/;

const Judgement = z.object({ supported: z.boolean() });

/** A recommendation whose risk breaks the rules says so rather than showing it. */
const NO_RISK = "No risk was stated.";

/** What a finding is called when its title is not supported and code has nothing measured to write one from. */
export const NEUTRAL_TITLE = "A change worth a look";

export async function verifyReport(draft: Report, ctx: VerifyContext): Promise<VerifyResult> {
  const checks: CheckRow[] = [];
  const all = new Map((await readFacts(ctx.ws)).map((f) => [f.id, f]));
  for (const f of draft.facts) if (!all.has(f.id)) all.set(f.id, f);
  const factIds = new Set(draft.facts.map((f) => f.id));

  // ── V2 recompute: every fact in the report ─────────────────────────────────────────────────────────────
  const v2 = await recomputeFacts(ctx.ws, draft.facts, all);
  for (const r of v2)
    checks.push({
      check: "V2",
      passed: r.ok,
      fact: r.fact,
      detail: `${r.how}: stored ${r.stored}, computed ${JSON.stringify(r.computed)}`,
    });
  const mismatched = v2.filter((r) => !r.ok);
  if (mismatched.length)
    throw new VerifyError(
      "RECOMPUTE_MISMATCH",
      `${mismatched.length} fact(s) don't recompute: ${mismatched.map((m) => m.fact).join(", ")}`,
      { mismatched },
    );
  // V2 on the scorecard's material flags (§12): recomputed from the row's facts with materiality(). After the facts' own
  // check, so a wrong band or change is reported as the fact it is, not as the flag it feeds.
  checks.push(...verifyMaterial(draft.scorecard, all));

  // V5 for facts: every cited input row exists in its table (a wrong row is an engine bug, like V2).
  const rows = await checkFactRows(ctx.ws, draft.facts, ctx.defs, ctx.catalog, ctx.grain);
  checks.push(...rows);
  const badRows = rows.filter((r) => !r.passed);
  if (badRows.length)
    throw new VerifyError("CITATION_MISMATCH", `${badRows.length} fact citation(s) point at rows that don't exist`, { badRows });

  // ── V3 re-derive: headline measures by an alternate path ──────────────────────────────────────────────
  const headline = new Set([...draft.findings.flatMap((f) => f.claims.flatMap((c) => c.facts)), ...placeholders(draft.summary.headline)]);
  const rederived: (Recomputed & { path: string })[] = [];
  for (const id of headline) {
    const f = all.get(id);
    if (f?.computation.kind !== "sql" || !f.metric_id) continue;
    const r = await rederive(ctx, f);
    if (r) rederived.push(r);
  }
  for (const r of rederived) checks.push({ check: "V3", passed: r.ok, fact: r.fact, detail: `${r.path}: ${r.stored} vs ${r.computed}` });
  const rederiveBad = rederived.filter((r) => !r.ok);
  if (rederiveBad.length)
    throw new VerifyError("REDERIVE_MISMATCH", `${rederiveBad.length} headline fact(s) differ on an alternate path`, { rederiveBad });

  // ── Claim passes ────────────────────────────────────────────────────────────────────────────────────────
  const sources = new Map(
    (
      await ctx.ws.all<{ id: string; kind: string; text: string | null; external: boolean }>(
        sql`SELECT id, kind, text, external FROM sources`,
      )
    ).map((s) => [s.id, s]),
  );
  const fileOf = new Map(draft.sources.map((x) => [x.id, x.file]));
  const external = externalFacts([...all.values()]);
  const memo = new Map<string, Set<string>>();
  /** The metrics a fact is measured from: its own, or those of the facts it was computed from. */
  const metricsOf = (id: string, seen = new Set<string>()): Set<string> => {
    const known = memo.get(id);
    if (known) return known;
    const f = all.get(id);
    const out = new Set<string>();
    if (f && !seen.has(id)) {
      seen.add(id);
      if (f.metric_id) out.add(f.metric_id);
      else for (const x of f.computation.inputs ?? []) for (const m of metricsOf(x, seen)) out.add(m);
    }
    memo.set(id, out);
    return out;
  };
  /** The web sources behind an external number (its external_quote ancestors' citations). */
  const externalSourcesOf = (id: string, seen = new Set<string>()): string[] => {
    const f = all.get(id);
    if (!f || seen.has(id)) return [];
    seen.add(id);
    if (f.computation.fn === "external_quote") return f.citations.map((c) => c.source_id);
    return (f.computation.inputs ?? []).flatMap((x) => externalSourcesOf(x, seen));
  };
  /** V4: a measured fact's SQL must be its metric's definition for its period and member filter. */
  const definitionProblem = (f: Fact): string | undefined => {
    if (f.computation.kind !== "sql") return undefined;
    const m = parseMeasured(f.label);
    const def = m ? ctx.defs.find((d) => d.id === m.metric) : undefined;
    if (!m || !def || m.where === null) return undefined;
    const compiled = compileMetric(def.id, ctx.defs, ctx.catalog, {
      from: m.period,
      to: m.period,
      grain: ctx.grain,
      ...(m.where ? { where: m.where } : {}),
    });
    const stored = Object.entries(f.computation.params ?? {})
      .filter(([k]) => /^\$\d+$/.test(k))
      .sort((a, b) => Number(a[0].slice(1)) - Number(b[0].slice(1)))
      .map(([, v]) => v);
    const same = compiled.text === f.computation.sql && JSON.stringify(compiled.params) === JSON.stringify(stored);
    return same ? undefined : `fact ${f.id}'s SQL is not the definition of ${def.id} for ${m.period}${m.where ? ` (${m.where})` : ""}`;
  };
  // V4 for margin: the metrics that read a cost role (agent-and-verifier §7).
  const costMetrics = await costRoleMetrics(ctx.ws, ctx.defs, ctx.catalog);
  const dropped = [...draft.verification.claims_dropped];
  const downgraded = [...draft.verification.claims_downgraded];
  let definitionViolations = 0;
  let citationsChecked = 0;
  let citationsUnsupported = 0;
  /** Claims whose judge step was skipped because the provider failed; after a rate limit the judge isn't asked again. */
  let judgeSkipped = 0;
  let judgeDown: string | undefined;

  /**
   * The claim rules of V1 (and V4's decline sign) on a text with its facts and citations: free numerals, unknown
   * placeholders, digits inside quotes, "fell {{N}}" with a signed value, and "more than the whole" without its
   * comparison. Claims, and every other text the report shows (the headline, titles, actions, not_advised), pass it.
   */
  // The job's own period years (from its facts' period labels and the data's end): a bare year in report text is a
  // date only if it is one of them (findFreeNumerals).
  const jobYears = periodYears([...[...all.values()].map((f) => f.label), ctx.periodEnd.slice(0, 7)]);
  const metricNames = ctx.defs.flatMap((d) => [d.label, d.id]);
  const ruleBreak = (
    text: string,
    facts: readonly string[],
    citations: Claim["citations"],
  ): readonly [CheckRow["check"], string] | undefined => {
    // V1: numbers only as placeholders, each a known fact listed by the claim.
    const free = findFreeNumerals(text, jobYears);
    if (free.length) return ["V1", `free numeral(s) ${free.join(", ")}`];
    const unknown = placeholders(text).find((id) => !factIds.has(id) || !facts.includes(id));
    if (unknown) return ["V1", `placeholder {{${unknown}}} is not a listed fact`];
    const said = withoutNames(text, metricNames);
    const spelled = numberWord(said);
    if (spelled) return ["V1", `number word “${spelled}” (write numbers as fact placeholders)`];
    // Quoted text may hold digits only when it really is quoted: from a cited source, or a name from the data.
    for (const span of quotedSpans(text).filter((q) => /\p{Nd}/u.test(q))) {
      // From a cited source: its text, the quote, or the source's own file name ("“email-0412.eml” says: …", which
      // code writes in small-model mode).
      const fromSource = citations.some(
        (x) =>
          flat(x.quote ?? "").includes(span) ||
          flat(sources.get(x.source_id)?.text ?? "").includes(span) ||
          flat(fileOf.get(x.source_id) ?? "") === span,
      );
      // A name from the data: a whole member value or label, never a fragment like a period's "04".
      const fromData =
        /\p{L}/u.test(span) && [...all.values()].some((f) => dataNames(f.label).some((n) => n.toLowerCase() === span.toLowerCase()));
      if (!fromSource && !fromData) return ["V1", `quoted “${span}” is not from a cited source or the data`];
    }
    // A decline is stated as a magnitude (report-schema §5a): "fell {{N}}" with a negative N reads as a double
    // negative ("fell −7,900") or an increase, depending on the renderer.
    for (const m of text.matchAll(
      /(?<![\p{L}])(?:fell|dropped|declined|decreased|shrank|lost|fall|drop|decline|decrease|упал\p{L}*|снизил\p{L}*|сократил\p{L}*|kamaydi|tushdi)(?![\p{L}])(?:\s+\p{L}+){0,3}\s+(?:by\s+|на\s+)?\{\{(N\d+)\}\}/giu,
    )) {
      const v = all.get(m[1] ?? "")?.value ?? 0;
      if (v < 0) return ["V4", `a word of decline is followed by the signed value {{${m[1]}}} (state the magnitude)`];
    }
    // "More than the whole drop" is a comparison, so it is held to a fact like any number: the claim must cite an
    // `abs_exceeds` fact equal to 1 (recomputed by V2 from its inputs; analysis-library §4.1) whose first input is the
    // change of the member quoted just before the phrase, so one member's comparison can't speak for another. The
    // label ends in `:delta:<member>` because the decomposer names each member's change `delta:<member>` (decompose.ts).
    const phrase = text.search(/more than the whole/i);
    if (phrase >= 0) {
      const named = [...text.slice(0, phrase).matchAll(/“([^”]+)”/g)].map((m) => m[1]).slice(-1);
      const backed = facts.some((id) => {
        const f = all.get(id);
        const first = all.get(f?.computation.inputs?.[0] ?? "");
        return f?.computation.fn === "abs_exceeds" && f.value === 1 && named.some((n) => flat(first?.label ?? "").endsWith(`:delta:${n}`));
      });
      if (!backed) return ["V1", "“more than the whole” is not backed by a comparison fact for the member it names"];
    }
    const meaning = meaningProblem(said, all);
    if (meaning) return ["V4", meaning];
    return undefined;
  };

  /** The code-written line that stands for a model sentence nothing judged: who said what, verbatim. */
  const quoteLine = (quoted: Claim["citations"]): string =>
    [...new Set(quoted.map((x) => `${q(fileOf.get(x.source_id) ?? x.source_id)} says: ${q(x.quote)}`))].join("; ");

  const checkClaim = async (c: Claim, where: string): Promise<Claim | undefined> => {
    const drop = (check: CheckRow["check"], reason: string) => {
      checks.push({ check, passed: false, claim: c.text, where, detail: `${where}: ${reason}` });
      dropped.push({ claim: c.text, reason: `${check}: ${reason}` });
      return undefined;
    };
    // V1 (and V4's decline sign): the shared text rules.
    const broken = ruleBreak(c.text, c.facts, c.citations);
    if (broken) return drop(broken[0], broken[1]);
    checks.push({ check: "V1", passed: true, claim: c.text, where, detail: where });

    // V4: each fact measures a defined metric with its unit/currency, period and filters; and the claim names no
    // other metric than the ones its facts come from (followed back through derived facts).
    // The metrics the claim may name are those of all its facts together (spec §7 V4), not of each fact alone: "revenue
    // fell {{N1}} as {{N2}} fewer bags sold" names revenue, which N1 measures, though N2 measures units.
    const from = new Set(c.facts.flatMap((id) => (all.has(id) ? [...metricsOf(id)] : [])));
    const lexicon = lexiconProblem(c.text, ctx.defs, from);
    for (const id of c.facts) {
      const f = all.get(id);
      if (!f) continue;
      const def = f.metric_id ? ctx.defs.find((d) => d.id === f.metric_id) : undefined;
      const problem =
        f.metric_id && !def
          ? `fact ${id} measures unknown metric ${f.metric_id}`
          : def && (UNIT[def.unit] ?? "other") !== f.unit && !(def.type === "ratio" && f.unit === "ratio")
            ? `fact ${id} is in ${f.unit}, ${def.id} is defined in ${def.unit}`
            : ((def && moneyUnitProblem(f, def)) ?? definitionProblem(f) ?? marginFactProblem(f, all, ctx.defs) ?? lexicon);
      if (problem) {
        definitionViolations++;
        return drop("V4", problem);
      }
    }
    const noCost = marginClaimProblem(c.text, c.facts, metricsOf, costMetrics, ctx.defs);
    if (noCost) {
      definitionViolations++;
      return drop("V4", noCost);
    }
    checks.push({ check: "V4", passed: true, claim: c.text, where, detail: where });

    // V8: a number derived from the web needs its web source cited.
    // The claim must cite the very web sources its external numbers were quoted from, each marked external.
    const needed = new Set(c.facts.filter((id) => external.has(id)).flatMap((id) => externalSourcesOf(id)));
    for (const src of needed) {
      const cited = c.citations.some((x) => x.source_id === src);
      if (!cited || !(sources.get(src)?.kind === "web" && sources.get(src)?.external))
        return drop("V8", "uses an external number without citing its web source");
    }
    checks.push({ check: "V8", passed: true, claim: c.text, detail: where });

    // V5: quotes exist in their sources; a claim shows a number or quotes a source; the judge confirms the quotes
    // support it.
    const quoted = c.citations.filter((x) => x.quote !== undefined);
    for (const x of quoted) {
      citationsChecked++;
      const text = sources.get(x.source_id)?.text ?? "";
      if (!text.includes(x.quote as string)) {
        citationsUnsupported++;
        return drop("V5", `the quote is not in source ${x.source_id}`);
      }
    }
    if (!quoted.length && !placeholders(c.text).length) return drop("V5", "no number and no quote to support it");
    // A code-written quotation line is the quotation itself: nothing to judge.
    const isQuoteLine = quoted.length > 0 && c.text === quoteLine(quoted);
    /** Why the judge did not answer for this claim, when it did not. */
    let unjudged: string | undefined;
    if (quoted.length && !isQuoteLine) {
      if (!ctx.judge) unjudged = "judge not configured";
      else if (judgeDown) unjudged = `judge unavailable (${judgeDown})`;
      else {
        // A quoted member name that reads as an instruction goes to the judge withheld, like at every planner door
        // (security §3): the judge still sees the claim's shape and the source excerpts.
        const claim = c.text.replace(/“[^”]*”|"[^"]*"/g, (x) => (screen(x) ? "“withheld”" : x));
        const system = renderPrompt("judge", {
          claim: data(claim),
          sources: data(quoted.map((x) => ({ source: x.source_id, quote: x.quote }))),
        });
        let supported = false;
        try {
          ({
            object: { supported },
          } = await ctx.judge.generateObject({ role: "judge", schema: Judgement, system, prompt: "Do these excerpts support the claim?" }));
        } catch (err) {
          // An answer that never validated (the excerpts are untrusted text that could cause it) counts as "not
          // supported". The provider being down, slow or out of quota leaves the claim unjudged. Anything else is an
          // engine bug and stops VERIFY.
          if (!(err instanceof ModelError)) throw err;
          if (err.code === "INVALID_OUTPUT") {
            citationsUnsupported++;
            return drop("V5", "the judge's answer did not validate; treated as not supported");
          }
          if (!["TIMEOUT", "RATE_LIMITED", "PROVIDER"].includes(err.code)) throw err;
          unjudged = `judge unavailable (${err.code})`;
          if (err.code === "RATE_LIMITED") judgeDown = err.code;
        }
        if (!unjudged && !supported) {
          citationsUnsupported++;
          return drop("V5", "the judge found the cited sources don't support the claim");
        }
      }
    }
    if (unjudged) {
      // The model's sentence was not judged, so it does not ship: the evidence does, as a quotation.
      judgeSkipped++;
      const line = quoteLine(quoted);
      checks.push({
        check: "V5",
        passed: false,
        claim: c.text,
        where,
        detail: `${where}: ${unjudged}; the sentence was replaced by its quotation`,
      });
      downgraded.push({
        claim: c.text,
        from: c.causal_grade ?? "correlated",
        to: "correlated",
        reason: `V5: ${unjudged}; replaced by the quotation`,
      });
      return { text: line, facts: [], citations: quoted, causal_grade: "correlated", verified: true };
    }
    checks.push({ check: "V5", passed: true, claim: c.text, detail: `${where}: ${quoted.length} quote(s)` });

    // V6: causal wording needs a document; otherwise the claim is reworded to correlational.
    const docs = c.citations.some((x) => ["document", "email"].includes(sources.get(x.source_id)?.kind ?? ""));
    let grade = c.causal_grade;
    if (GRADE_RANK[grade ?? "correlated"] >= 2 && !docs) {
      downgraded.push({ claim: c.text, from: grade ?? "", to: "correlated", reason: "V6: no source document cited" });
      grade = "correlated";
    }
    let text = c.text;
    if (isCausal(text) && GRADE_RANK[grade ?? "correlated"] < 2) {
      text = rewriteCorrelational(text);
      downgraded.push({
        claim: c.text,
        from: grade ?? "correlated",
        to: "correlated",
        reason: `V6: causal wording without a supporting document; reworded to “${text}”`,
      });
      checks.push({ check: "V6", passed: false, claim: c.text, detail: `${where}: reworded` });
    } else checks.push({ check: "V6", passed: true, claim: c.text, detail: where });

    return { ...c, text, ...(grade ? { causal_grade: grade } : {}), verified: true };
  };

  const findings: Finding[] = [];
  for (const f of draft.findings) {
    const claims: Claim[] = [];
    for (const c of f.claims) {
      const ok = await checkClaim(c, `finding ${f.id}`);
      // Two sentences replaced by the same quotation are one.
      if (ok && !claims.some((x) => x.text === ok.text)) claims.push(ok);
    }
    // V7 (cascade): a finding needs at least one verified claim.
    if (!claims.length) {
      dropped.push({ claim: f.title, reason: `V7: finding ${f.id} has no verified claim left` });
      checks.push({ check: "V7", passed: false, detail: `finding ${f.id} dropped` });
      continue;
    }
    findings.push({ ...f, claims });
  }
  // V6 for model-written plain text (titles, headline, actions): causal words need a document-supported claim
  // in the finding they speak for; otherwise they are reworded like claims.
  const documented = new Set(
    findings.filter((f) => f.claims.some((c) => GRADE_RANK[c.causal_grade ?? "correlated"] >= 2)).map((f) => f.id),
  );
  const plain = (text: string, ok: boolean, where: string): string => {
    if (ok || !isCausal(text)) return text;
    const reworded = rewriteCorrelational(text);
    downgraded.push({
      claim: text,
      from: "causal wording",
      to: "correlated",
      reason: `V6: ${where} without a supporting document; reworded to “${reworded}”`,
    });
    checks.push({ check: "V6", passed: false, where, detail: `${where}: reworded` });
    return reworded;
  };
  /** Why a title or headline is not supported by these findings' facts and quotes, else undefined. */
  const unsupported = (text: string, about: readonly Finding[]): readonly [CheckRow["check"], string] | undefined => {
    const facts = about.flatMap((f) => f.claims.flatMap((c) => c.facts));
    const citations = about.flatMap((f) => f.claims.flatMap((c) => c.citations));
    const broken = ruleBreak(text, facts, citations);
    if (broken) return broken;
    const measured = [...new Set(facts)];
    const changes = measured.map((id) => all.get(id)).filter((f) => f?.computation.fn === "delta");
    const names = [
      ...measured.flatMap((id) => [...metricsOf(id)]).flatMap((m) => [m, ctx.defs.find((d) => d.id === m)?.label ?? ""]),
      ...measured.flatMap((id) => dataNames(all.get(id)?.label ?? "").slice(1)),
      ...about.flatMap((f) => (f.drivers ?? []).map((d) => d.label)),
      ...citations.map((c) => c.quote ?? ""),
      // Only the directions the findings' own changes show.
      changes.some((f) => (f?.value ?? 0) < 0) ? FALL_WORDS : "",
      changes.some((f) => (f?.value ?? 0) > 0) ? RISE_WORDS : "",
    ];
    const extra = unsupportedWords(text, names);
    return extra.length ? ["V5", "not supported by the finding's facts or quotes"] : undefined;
  };
  for (const [k, f] of findings.entries()) {
    // A title is text the reader sees like a claim. One that its own claims don't support is replaced by the title
    // code writes from what was measured.
    const own = codeTitle(f, all, ctx.defs);
    const broken = f.title === own ? undefined : unsupported(f.title, [f]);
    if (broken) {
      checks.push({ check: broken[0], passed: false, where: `the title of ${f.id}`, detail: `the title of ${f.id}: ${broken[1]}` });
      dropped.push({ claim: f.title, reason: `${broken[0]}: the title of ${f.id}: ${broken[1]}; replaced by a title written by code` });
    }
    const title = broken ? (own ?? NEUTRAL_TITLE) : f.title;
    findings[k] = { ...f, title: plain(title, documented.has(f.id), `the title of ${f.id}`) };
  }
  // Confidence reasons are model text too: one that breaks the rules is left out.
  for (const [k, f] of findings.entries()) {
    const facts = f.claims.flatMap((c) => c.facts);
    const citations = f.claims.flatMap((c) => c.citations);
    findings[k] = {
      ...f,
      confidence_reasons: f.confidence_reasons.filter((reason) => {
        const broken = ruleBreak(reason, facts, citations);
        if (broken) checks.push({ check: broken[0], passed: false, where: `finding ${f.id}`, detail: `a reason of ${f.id}: ${broken[1]}` });
        return !broken;
      }),
    };
  }
  const kept = new Set(findings.map((f) => f.id));

  const recommendations: Recommendation[] = [];
  for (const r of draft.recommendations) {
    const because = r.because.filter((b) => kept.has(b));
    const problem = !because.length
      ? "no verified finding supports it"
      : !factIds.has(r.impact.low) || !factIds.has(r.impact.high)
        ? "its impact facts are missing"
        : !(r.check.by > ctx.periodEnd)
          ? `its check date ${r.check.by} is not after the data (${ctx.periodEnd})`
          : !factIds.has(r.check.threshold)
            ? "its check threshold is not a fact"
            : undefined;
    if (problem) {
      dropped.push({ claim: r.action, reason: `V7: ${problem}` });
      checks.push({ check: "V7", passed: false, detail: `recommendation ${r.id}: ${problem}` });
      continue;
    }
    const rationale: Claim[] = [];
    for (const c of r.rationale) {
      const ok = await checkClaim(c, `recommendation ${r.id}`);
      if (ok) rationale.push(ok);
    }
    if (r.rationale.length && !rationale.length) {
      // The action keeps its grounding: the finding's own code-written claim stands in for the unsupported reason.
      const backing = findings.find((f) => f.id === because[0]);
      const own = backing?.claims.find((c) => c.causal_grade === "observed" && c.facts.length) ?? backing?.claims[0];
      if (!own) continue;
      checks.push({ check: "V7", passed: false, detail: `recommendation ${r.id}: rationale replaced by the claim of ${backing?.id}` });
      rationale.push(own);
    }
    // The action and not_advised are text the reader sees: the same rules as claims (with the rationale's facts).
    const rationaleFacts = rationale.flatMap((c) => c.facts);
    const actionBroken = ruleBreak(r.action, rationaleFacts, []);
    if (actionBroken) {
      dropped.push({ claim: r.action, reason: `${actionBroken[0]}: the action of ${r.id}: ${actionBroken[1]}` });
      checks.push({ check: actionBroken[0], passed: false, detail: `recommendation ${r.id}: ${actionBroken[1]}` });
      continue;
    }
    const notAdvisedBroken = r.not_advised ? ruleBreak(r.not_advised, rationaleFacts, []) : undefined;
    if (notAdvisedBroken) {
      dropped.push({ claim: r.not_advised ?? "", reason: `${notAdvisedBroken[0]}: not_advised of ${r.id}: ${notAdvisedBroken[1]}` });
      checks.push({ check: notAdvisedBroken[0], passed: false, detail: `not_advised of ${r.id}: ${notAdvisedBroken[1]}` });
    }
    checks.push({ check: "V7", passed: true, detail: `recommendation ${r.id}` });
    const backed = because.some((b) => documented.has(b));
    // Built without the drafted not_advised, so a broken one is left out rather than spread back in.
    const { not_advised: _drafted, ...rest } = r;
    const riskBroken = ruleBreak(
      r.risk,
      rationaleFacts,
      rationale.flatMap((c) => c.citations),
    );
    if (riskBroken) checks.push({ check: riskBroken[0], passed: false, detail: `the risk of ${r.id}: ${riskBroken[1]}` });
    recommendations.push({
      ...rest,
      risk: riskBroken ? NO_RISK : r.risk,
      action: plain(r.action, backed, `the action of ${r.id}`),
      ...(r.not_advised && !notAdvisedBroken ? { not_advised: plain(r.not_advised, backed, `not_advised of ${r.id}`) } : {}),
      because,
      rationale,
    });
  }

  if (judgeSkipped)
    checks.push({ check: "V5", passed: true, detail: `judge skipped for ${judgeSkipped} claim(s): the judge provider was unavailable` });
  // Summary after the cascade: bullets from the surviving findings; a headline that no longer holds falls back.
  const bullets = findings.flatMap((f) => f.claims.slice(0, 1)).slice(0, 5);
  const surviving = new Set(findings.flatMap((f) => f.claims.flatMap((c) => c.facts)));
  // The headline is held to the titles' rule over all surviving findings. A replaced one is the first finding's title.
  const headlineBroken =
    findings.length && !draft.summary.no_numbers && !findings.some((f) => f.title === draft.summary.headline)
      ? unsupported(draft.summary.headline, findings)
      : findings.length
        ? undefined
        : draft.findings.length
          ? (["V7", "no finding survived"] as const)
          : ruleBreak(draft.summary.headline, [...surviving], []);
  const fallback = findings.find((f) => f.title !== NEUTRAL_TITLE)?.title ?? findings[0]?.title ?? "No verified findings for this period.";
  if (headlineBroken)
    dropped.push({ claim: draft.summary.headline, reason: `${headlineBroken[0]}: the headline: ${headlineBroken[1]}; replaced` });
  // Causal words in the headline need a document behind the finding it speaks for: the findings whose facts its
  // placeholders use, the finding whose title it fell back to, or (with neither) the top finding.
  const headlineDraft = headlineBroken ? fallback : draft.summary.headline;
  const usedIds = new Set(placeholders(headlineDraft));
  const about = headlineBroken
    ? findings.filter((f) => f.title === fallback)
    : usedIds.size
      ? findings.filter((f) => f.claims.some((c) => c.facts.some((id) => usedIds.has(id))))
      : findings.slice(0, 1);
  const headlineText = plain(
    headlineDraft,
    about.some((f) => documented.has(f.id)),
    "the headline",
  );
  checks.push({
    check: headlineBroken ? headlineBroken[0] : "V1",
    passed: !headlineBroken,
    detail: headlineBroken ? `headline replaced by a finding's title: ${headlineBroken[1]}` : "headline",
  });

  // V1 on "Analyses not run" (§13): a reason with a number in it is dropped and listed.
  const notRun = checkNotRun(draft.analyses_not_run ?? [], jobYears);
  for (const d of notRun.dropped) {
    dropped.push(d);
    checks.push({ check: "V1", passed: false, detail: d.reason });
  }
  const verifiedFacts = new Set(v2.filter((r) => r.ok).map((r) => r.fact));
  // References to dropped findings and recommendations go too (assumptions, open questions).
  const live = new Set([...findings.map((f) => f.id), ...recommendations.map((r) => r.id), ...draft.metrics.map((m) => m.id)]);
  const assumptions = liveAssumptions(draft.assumptions, findings, new Map(draft.facts.map((f) => [f.id, f])), live);
  const citations = findings.flatMap((f) => f.claims.flatMap((c) => c.citations));
  const openQuestions = draft.open_questions
    .filter((x) => !ruleBreak(x.question, [...surviving], citations) && !ruleBreak(x.why_it_matters, [...surviving], citations))
    .map((x) => ({ ...x, would_change: x.would_change.filter((id) => live.has(id)) }));
  const { recommendations_note: _draftNote, ...draftRest } = draft;
  const report: Report = {
    ...draftRest,
    summary: { ...draft.summary, headline: headlineText, bullets },
    findings: withoutLostCaveats(findings, draft.assumptions, assumptions),
    recommendations,
    ...noteAfterVerify(draft, findings.length, recommendations.length),
    assumptions,
    open_questions: openQuestions,
    ...(draft.analyses_not_run ? { analyses_not_run: notRun.kept } : {}),
    // A dependence finding the passes dropped leaves its concentration entry (the facts stay; they are verified above).
    ...(draft.concentration
      ? {
          concentration: draft.concentration.map(({ dependence, ...c }) => (dependence && live.has(dependence) ? { ...c, dependence } : c)),
        }
      : {}),
    facts: draft.facts.map((f) => ({ ...f, verified: verifiedFacts.has(f.id) })),
    verification: {
      numbers_checked: v2.length,
      numbers_mismatched: 0,
      rederived_metrics: rederived.length,
      rederivation_mismatches: 0,
      definition_violations: definitionViolations,
      citations_checked: citationsChecked,
      citations_unsupported: citationsUnsupported,
      claims_dropped: dedupe(dropped),
      claims_downgraded: dedupe(downgraded),
    },
  };
  const integrity = checkReportIntegrity(report);
  if (integrity.length)
    throw new VerifyError("UNVERIFIABLE", `the verified report breaks integrity: ${integrity[0]?.path} ${integrity[0]?.message}`, {
      integrity,
    });
  return { report, checks };
}

/** V3: a total measure of a sum/count (or ratio) metric, recomputed grouped by a dimension and summed in code. */
async function rederive(ctx: VerifyContext, f: Fact): Promise<(Recomputed & { path: string }) | undefined> {
  const def = ctx.defs.find((d) => d.id === f.metric_id);
  const period = new RegExp(`^${f.metric_id}_(.+)$`).exec(f.label)?.[1];
  if (!def || !period) return undefined; // member facts carry a filter in their label: only totals are re-derived
  const q = { from: period, to: period, grain: ctx.grain };
  const grouped = async (d: MetricDef): Promise<number | undefined> => {
    const dim = d.dimensions?.[0];
    if (!dim || !(d.type === "sum" || d.type === "count")) return undefined;
    const rows = await runMetric(ctx.ws, d.id, ctx.defs, ctx.catalog, { ...q, groupBy: [dim] });
    return rows.reduce((a, r) => a + Number(r.value ?? 0), 0);
  };
  if (def.type === "sum" || def.type === "count") {
    const v = await grouped(def);
    if (v === undefined) return undefined;
    return { fact: f.id, stored: f.value, computed: v, ok: same(f.value, v), how: "V3", path: `Σ of ${def.id} by ${def.dimensions?.[0]}` };
  }
  if (def.type === "ratio") {
    const term = (t: unknown) =>
      t && typeof t === "object" && "metric" in t ? ctx.defs.find((d) => d.id === (t as { metric: string }).metric) : undefined;
    const num = term(def.numerator);
    const den = term(def.denominator);
    if (!num || !den) return undefined;
    const [n, d] = [await grouped(num), await grouped(den)];
    if (n === undefined || d === undefined || d === 0) return undefined;
    const v = (n / d) * (def.unit === "percent" ? 100 : 1);
    return { fact: f.id, stored: f.value, computed: v, ok: same(f.value, v), how: "V3", path: `Σ ${num.id} ÷ Σ ${den.id} by dimension` };
  }
  return undefined;
}

/**
 * V5 for facts: the cited rows are rows the fact's metric actually reads for its period (and member), found again
 * with the metric's own row query. Facts whose label can't be re-derived (helper metrics, "(other)") fall back to
 * checking that the rows exist in the cited table.
 */
export async function checkFactRows(
  ws: Workspace,
  facts: readonly Fact[],
  defs: readonly MetricDef[] = [],
  catalog?: Catalog,
  grain: Grain = "month",
): Promise<CheckRow[]> {
  const cited = facts.flatMap((f) => {
    const citations = f.citations.filter((c) => c.rows?.length);
    if (!citations.length) return [];
    const m = parseMeasured(f.label);
    const def = m ? defs.find((d) => d.id === m.metric) : undefined;
    const measured = m && def && m.where !== null ? { def, period: m.period, where: m.where } : undefined;
    return [{ f, citations, measured }];
  });

  // Every row set is read once: a metric's input rows for one period and member, which many facts share, and for the
  // facts without such a query, the cited rows that exist in each table.
  const sets = new Map<string, Set<number>>();
  const queries: { q: Sql; key: string }[] = [];
  const inputKey = (m: { def: MetricDef; period: string; where: string | undefined }, source: string) =>
    JSON.stringify([m.def.id, m.period, m.where, source]);
  const compiled = new Set<string>();
  const existing = new Map<string, Set<number>>();
  for (const { citations, measured } of cited) {
    if (measured && catalog) {
      const { def, period, where } = measured;
      const once = inputKey(measured, "");
      if (compiled.has(once)) continue;
      compiled.add(once);
      for (const q of compileMetricRows(def.id, defs, catalog, { period, grain, ...(where ? { where } : {}), limit: 10_000_000 }))
        queries.push({ q: q.rows, key: inputKey(measured, catalog.get(q.table)?.id ?? q.table) });
    } else
      for (const c of citations.filter((x) => TABLE_ID.test(x.source_id))) {
        const rows = existing.get(c.source_id) ?? new Set<number>();
        for (const r of c.rows ?? []) rows.add(r);
        existing.set(c.source_id, rows);
      }
  }
  for (const [source, rows] of existing)
    queries.push({
      q: sql`SELECT DISTINCT _row FROM ${ident(tableName(source))} WHERE list_contains(${JSON.stringify([...rows])}::INTEGER[], _row)`,
      key: source,
    });
  await ws.each<{ _row: number }>(
    queries.map((x) => x.q),
    (rows, i) => {
      const key = queries[i]?.key ?? "";
      const set = sets.get(key) ?? new Set<number>();
      for (const r of rows) set.add(r._row);
      sets.set(key, set);
    },
  );

  const out: CheckRow[] = [];
  for (const { f, citations, measured } of cited)
    for (const c of citations) {
      const rows = c.rows ?? [];
      if (measured && catalog) {
        const set = sets.get(inputKey(measured, c.source_id));
        const stray = rows.filter((r) => !set?.has(r));
        const what = `${measured.def.id} for ${measured.period}`;
        out.push({
          check: "V5",
          passed: stray.length === 0,
          fact: f.id,
          detail: stray.length
            ? `rows ${stray.slice(0, 5).join(", ")} of ${c.source_id} are not read by ${what}`
            : `${rows.length} cited row(s) are inputs of ${what}`,
        });
      } else if (TABLE_ID.test(c.source_id)) {
        const ok = rows.every((r) => sets.get(c.source_id)?.has(r));
        out.push({
          check: "V5",
          passed: ok,
          fact: f.id,
          detail: ok ? `${rows.length} cited row(s) exist in ${c.source_id}` : `cited rows missing from ${c.source_id}`,
        });
      }
    }
  return out;
}

function dedupe<T>(xs: readonly T[]): T[] {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const k = JSON.stringify(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export async function persistChecks(ws: Workspace, checks: readonly CheckRow[]): Promise<void> {
  await ws.run(sql`DELETE FROM verification`);
  // claim_id holds where the claim sits (e.g. "finding F1"); the claim text goes in the detail.
  await ws.insert(
    sql`INSERT INTO verification VALUES `,
    checks.map(
      (c, i) =>
        sql`(${`V${i + 1}`}, ${c.where ?? null}, ${c.fact ?? null}, ${c.check}, ${c.passed}, ${c.claim ? `${c.detail} — “${c.claim}”` : c.detail})`,
    ),
  );
}

/**
 * The note on an empty recommendations section (report-schema §1). Recommendations that reached this stage and
 * were all dropped here read as "none passed"; a note DECIDE set stays; any shipped recommendation clears it.
 */
export function noteAfterVerify(draft: Report, findings: number, kept: number): Pick<Report, "recommendations_note"> {
  if (kept > 0 || findings === 0 || draft.summary.no_numbers) return {};
  if (draft.recommendations.length > 0) return { recommendations_note: "none_passed" };
  return draft.recommendations_note ? { recommendations_note: draft.recommendations_note } : {};
}

/**
 * Assumptions after VERIFY: references to dropped findings go. An engine caveat follows what justifies it: the
 * seasonal one stays only on a finding that still has a claim comparing November with December, and a caveat left with
 * no finding to qualify is removed, so no orphan caveat stays in the report. Other assumptions stay as they were.
 */
export function liveAssumptions(
  assumptions: readonly Assumption[],
  findings: readonly Finding[],
  facts: ReadonlyMap<string, Fact>,
  live: ReadonlySet<string>,
): Assumption[] {
  const justified = (id: string, caveat: Assumption["caveat"]) =>
    caveat !== "seasonal" || (findings.find((f) => f.id === id)?.claims ?? []).some((c) => statesDecemberStep(c, facts));
  return assumptions
    .map((a) => ({ ...a, affects: a.affects.filter((x) => live.has(x) && justified(x, a.caveat)) }))
    .filter((a) => !a.caveat || a.affects.length > 0);
}

/** A finding no longer lists a caveat that stopped applying to it (the caveat's `affects` is the source of truth). */
export function withoutLostCaveats(findings: readonly Finding[], drafted: readonly Assumption[], kept: readonly Assumption[]): Finding[] {
  const caveats = new Set(drafted.filter((a) => a.caveat).map((a) => a.id));
  const applies = (id: string, finding: string) => kept.find((a) => a.id === id)?.affects.includes(finding) ?? false;
  return findings.map((f) => ({ ...f, assumptions: f.assumptions.filter((id) => !caveats.has(id) || applies(id, f.id)) }));
}
