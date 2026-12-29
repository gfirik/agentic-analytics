// Titles and the headline (agent-and-verifier §7): text without numbers beside it to be checked against, so each of its
// words, directions and periods is held to the findings it speaks for.
import { labelMember } from "@agentic-analytics/agent";
import type { Fact, Finding, MetricDef } from "@agentic-analytics/schema";
import { directionWords } from "./directions.ts";
import { dataNames } from "./labels.ts";
import { CLAUSE, unquoted, withoutNames } from "./meaning.ts";
import { about as isAbout, namedPeriods, periodsOf } from "./periods.ts";
import { unsupportedWords } from "./supported.ts";

export interface TitleContext {
  readonly facts: ReadonlyMap<string, Fact>;
  readonly defs: readonly MetricDef[];
  /** The metrics a fact is measured from, through its inputs. */
  readonly metricsOf: (id: string) => ReadonlySet<string>;
}

interface Change {
  readonly fact: Fact;
  readonly member: string | undefined;
  readonly metrics: readonly string[];
}

const has = (text: string, name: string): boolean => name !== "" && withoutNames(text, [name]) !== text;

/** The changes a clause speaks of: of the members it names, else of the metric it names, else the finding's main one. */
function meant(clause: string, changes: readonly Change[]): readonly Change[] {
  const ofMember = changes.filter((c) => c.member !== undefined && has(clause, c.member));
  if (ofMember.length) return ofMember;
  // The longest name wins: "Revenue per customer" is not "Revenue".
  const metric = [...new Set(changes.flatMap((c) => c.metrics))].filter((n) => has(clause, n)).sort((a, b) => b.length - a.length)[0];
  const ofMetric = changes.filter((c) => metric !== undefined && c.metrics.includes(metric));
  const whole = ofMetric.filter((c) => c.member === undefined);
  return whole.length ? whole : ofMetric.length ? ofMetric : changes.slice(0, 1);
}

/**
 * The text without the direction words the findings' own changes show; one the other way stays, and is unsupported.
 * "Lost" stays too: it states an event.
 */
function withoutDirections(text: string, changes: readonly Change[]): string {
  const signs = new Set(changes.map((c) => Math.sign(c.fact.value)));
  const allowed = directionWords(text).filter((w) => signs.has(w.sign) && !/^lost$/i.test(text.slice(w.start, w.end)));
  return allowed.reduceRight((t, w) => `${t.slice(0, w.start)} ${t.slice(w.end)}`, text);
}

/** Why a title or headline is not supported by these findings' facts and quotes, else undefined. */
export function titleProblem(text: string, findings: readonly Finding[], ctx: TitleContext): string | undefined {
  const claims = findings.flatMap((f) => f.claims);
  const ids = [...new Set(claims.flatMap((c) => c.facts))];
  const facts = ids.flatMap((id) => ctx.facts.get(id) ?? []);
  const quotes = claims.flatMap((c) => c.citations.map((x) => x.quote ?? ""));
  const metricNames = (id: string) => [...ctx.metricsOf(id)].flatMap((m) => [ctx.defs.find((d) => d.id === m)?.label ?? "", m]);
  const names = [
    ...ids.flatMap(metricNames),
    ...facts.flatMap((f) => dataNames(f.label).slice(1)),
    ...findings.flatMap((f) => (f.drivers ?? []).map((d) => d.label)),
  ];
  const changes: Change[] = facts
    // The size of a change ("wholesale fell {{N1}}") stands for the change itself.
    .flatMap((f) => (f.computation.fn === "abs" ? (ctx.facts.get(f.computation.inputs?.[0] ?? "") ?? []) : f))
    // The change on the same month last year is said as such, never as "fell"; an effect (price, mix) is no change either.
    .filter((f) => ["delta", "theil_sen"].includes(f.computation.fn ?? "") && f.value !== 0 && !/:yoy_/.test(f.label))
    .map((fact) => ({ fact, member: labelMember(fact.label), metrics: metricNames(fact.id) }));

  if (unsupportedWords(withoutDirections(text, changes), [...names, ...quotes]).length)
    return "not supported by the finding's facts or quotes";

  // "Driven by" and "led by" name what the decomposition found, nothing else.
  const by = /(?<!\p{L})(?:driven|led)(?!\p{L})(.*)/iu.exec(text)?.[1];
  if (by !== undefined && !findings.some((f) => f.drivers?.some((d) => has(by, d.label.replace(/^“|”$/g, "")))))
    return "it names a driver the decomposition did not find";

  const bare = withoutNames(unquoted(text), names);
  const measured = facts.flatMap((f) => periodsOf(f, ctx.facts));
  const quoted = quotes.flatMap(namedPeriods);
  for (const p of namedPeriods(bare))
    if (isAbout([p], measured) === false && isAbout([p], quoted) !== true) return "it names a period the finding is not about";

  for (const clause of text.split(CLAUSE)) {
    const own = withoutNames(clause, names);
    const signs = new Set(directionWords(own).map((w) => w.sign));
    if (signs.size !== 1) continue;
    const subject = meant(clause, changes);
    const when = namedPeriods(own);
    const then = when.length ? subject.filter((c) => isAbout(when, periodsOf(c.fact, ctx.facts)) !== false) : subject;
    if (subject.length && !then.some((c) => signs.has(c.fact.value < 0 ? -1 : 1))) return `“${clause.trim()}” is not what was measured`;
  }
  return undefined;
}
