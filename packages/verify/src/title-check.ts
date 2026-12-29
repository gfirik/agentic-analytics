// Titles and the headline (agent-and-verifier §7): text without numbers beside it to be checked against, so each of its
// words, directions and periods is held to the findings it speaks for.
import { labelMember } from "@agentic-analytics/agent";
import type { Fact, Finding, MetricDef } from "@agentic-analytics/schema";
import { directionWords } from "./directions.ts";
import { dataNames } from "./labels.ts";
import { CLAUSE, unquoted, withoutNames } from "./meaning.ts";
import { about as isAbout, namedPeriods, periodsOf } from "./periods.ts";
import { sameWord, unsupportedWords, wordsOf } from "./supported.ts";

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

/** Words of a metric's name that say how it is counted, not what. */
const HOW = new Set(wordsOf("number count total average amount sum rate share value per of the and a in кол количество число сумма soni"));

/** The metrics a clause names, by the words of their names in any form ("orders" is "Number of orders"): the best matches. */
function metricsNamed(clause: string, defs: readonly MetricDef[]): ReadonlySet<string> {
  const said = wordsOf(clause);
  const scored = defs.map((d) => {
    const words = [...new Set(wordsOf(d.label))];
    const hit = words.filter((w) => said.some((s) => sameWord(s, w)));
    return { id: d.id, hits: hit.some((w) => !HOW.has(w)) ? hit.length : 0, part: hit.length / Math.max(1, words.length) };
  });
  const best = scored.reduce((m, x) => (x.hits > m.hits || (x.hits === m.hits && x.part > m.part) ? x : m), { id: "", hits: 0, part: 0 });
  return new Set(scored.filter((x) => x.hits > 0 && x.hits === best.hits && x.part === best.part).map((x) => x.id));
}

/** The changes a clause speaks of: of the members it names, else of the metric it names, else the finding's main one. */
function meant(clause: string, changes: readonly Change[], defs: readonly MetricDef[]): readonly Change[] {
  const ofMember = changes.filter((c) => c.member !== undefined && has(clause, c.member));
  if (ofMember.length) return ofMember;
  const metrics = metricsNamed(clause, defs);
  if (!metrics.size) return changes.slice(0, 1);
  const ofMetric = changes.filter((c) => c.metrics.some((m) => metrics.has(m)));
  const whole = ofMetric.filter((c) => c.member === undefined);
  return whole.length ? whole : ofMetric;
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
    .map((fact) => ({ fact, member: labelMember(fact.label), metrics: [...ctx.metricsOf(fact.id)] }));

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

  // Each clause with a direction is held to what it names; a clause that only names something ("Revenue and orders rose")
  // shares the direction of the next clause, or of the one before when it comes last ("a drop in revenue and orders").
  const wrong = (clause: string, sign: number): boolean => {
    const subject = meant(clause, changes, ctx.defs);
    const when = namedPeriods(withoutNames(clause, names));
    const then = when.length ? subject.filter((c) => isAbout(when, periodsOf(c.fact, ctx.facts)) !== false) : subject;
    return !then.some((c) => Math.sign(c.fact.value) === sign);
  };
  let waiting: string[] = [];
  let last: number | undefined;
  for (const clause of text.split(CLAUSE)) {
    const signs = new Set(directionWords(withoutNames(clause, names)).map((w) => w.sign));
    const [sign] = signs;
    if (signs.size > 1) continue;
    if (sign === undefined) {
      if (onlyNames(clause, names)) waiting.push(clause);
      continue;
    }
    const bad = [...waiting, clause].find((c) => wrong(c, sign));
    if (bad !== undefined) return `“${bad.trim()}” is not what was measured`;
    waiting = [];
    last = sign;
  }
  const bad = last === undefined ? undefined : waiting.find((c) => wrong(c, last));
  return bad === undefined ? undefined : `“${bad.trim()}” is not what was measured`;
}

/** Whether a clause holds names from the data and, at most, an article or a date. */
function onlyNames(clause: string, names: readonly string[]): boolean {
  const known = [...new Set(names.flatMap(wordsOf))];
  const words = wordsOf(clause);
  const named = (w: string) => known.some((k) => sameWord(w, k));
  const small = new Set(wordsOf("the a an both also in of"));
  return words.some(named) && words.every((w) => named(w) || small.has(w) || namedPeriods(`in ${w}`).length > 0);
}
