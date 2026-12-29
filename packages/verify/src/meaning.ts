// What a sentence says about its numbers (agent-and-verifier §7): number words, direction words against the sign of
// the fact in the same clause, named periods against the fact's period, and swapped before/after. All deterministic.
// Quoted text is someone else's words and is never judged here.
import { labelPeriod } from "@agentic-analytics/agent";
import { type Fact, placeholders, QUOTED } from "@agentic-analytics/schema";
import { directionWords, plainApostrophes } from "./directions.ts";
import { about, type Named, namedPeriods, ownPeriod, periodsOf } from "./periods.ts";

/** The text without its quotations. */
export const unquoted = (text: string): string => text.replace(QUOTED, " ");

/**
 * The text without the metrics' own names, which are the owner's words and not a statement: "Card spending (NZD
 * million)" states no million, and "Lost customers rose" no fall.
 */
export function withoutNames(text: string, names: readonly string[]): string {
  const known = names.filter((n) => n.trim() !== "").sort((a, b) => b.length - a.length);
  if (!known.length) return text;
  const any = known.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${any})(?![\\p{L}\\p{N}])`, "giu"), " ");
}

const ALLOWED = /\b(?:first|second|other) half\b|\bhalf[- ]year\p{L}*|\bdouble[- ]check\p{L}*|\b(?:between )?the two\b|\bone of\b/giu;
const NUMBER_WORDS =
  /(?<![\p{L}'])(?:zero|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|billions?|dozens?|half|halved|halves|halving|double[ds]?|doubling|triple[ds]?|tripling|quadrupled|twice|thrice|(?:a|one) (?:third|quarter|fifth|tenth) of|by (?:a|one) (?:third|quarter|fifth|tenth)|(?:two|three|four|five|six|seven|eight|nine|ten|hundred)fold|два|две|двух|двум\p{L}*|три|трех|трёх|четыре|четыр[её]х|пять|пяти|шесть|шести|семь|семи|восемь|восьми|девять|девяти|десять|десяти|двадцат\p{L}*|тридцат\p{L}*|сорок|пятьдесят|сто|тысяч\p{L}*|миллион\p{L}*|вдвое|втрое|удво\p{L}*|утро(?:ил|ен)\p{L}*|трет[ьи]|четверт[ьи]|половин\p{L}*|ikki|uch|uchta|to'rt|besh|olti|yetti|sakkiz|to'qqiz|o'n|yigirma|o'ttiz|qirq|ellik|yarmi|(?:ikki|to'rt|besh|olti|yetti|sakkiz|to'qqiz|o'n|yigirma|o'ttiz|qirq|ellik)ta)(?![\p{L}'])/iu;

const spelled = (text: string): string | undefined => NUMBER_WORDS.exec(plainApostrophes(text).replace(ALLOWED, " "))?.[0];

/** The first number written as a word outside quotations, if any. */
export const numberWord = (text: string): string | undefined => spelled(unquoted(text));

/** Whether a quotation holds a number, in digits or in words: only a source or the data may say it. */
export const statesNumber = (quotation: string): boolean => /\p{Nd}/u.test(quotation) || spelled(quotation) !== undefined;

/** Names from the data that can be taken out of a sentence: not one that is itself a word the rules look for ("Growth"). */
export const plainNames = (names: readonly string[]): string[] =>
  names.filter((n) => n.length > 2 && (/[\s-]/.test(n) || !(spelled(n) || directionWords(n).length || namedPeriods(`in ${n}`).length)));

/** Clause ends. A comma before "by", "to" or "from" carries on: "rose in April, by {{N1}}". */
export const CLAUSE =
  /,(?!\s*(?:by|to|from)\s)|[;.!?()—]|\s(?:and|while|but|whereas|after|because|as|when|with|following|followed|amid|despite|before|since|coincid\p{L}*|alongside|around|versus|vs|than|и|но|а|после)\s/iu;

/** Signed changes: their sign is the direction. Anything else is a level, which has none. */
const CHANGE_FNS: ReadonlySet<string> = new Set([
  "delta",
  "pct_change",
  "theil_sen",
  "share_shift",
  "pvm.v1",
  "pvm_margin.v1",
  "ratemix.v1",
]);

/** The signs a fact can stand for: a change's own, or for a magnitude (`abs`) that of what it is the size of. */
function signsOf(f: Fact | undefined, facts: ReadonlyMap<string, Fact>): number[] {
  if (!f) return [];
  if (f.computation.fn === "abs") return signsOf(facts.get(f.computation.inputs?.[0] ?? ""), facts);
  return CHANGE_FNS.has(f.computation.fn ?? "") && f.value !== 0 ? [Math.sign(f.value)] : [];
}

/** For "rose to {{level}}": the signs of the changes measured into that level. */
const signsInto = (id: string, facts: ReadonlyMap<string, Fact>): number[] =>
  [...facts.values()]
    .filter((f) => f.computation.fn === "delta" && f.computation.inputs?.[0] === id && f.value !== 0)
    .map((f) => Math.sign(f.value));

/** A verb between the word and the number that makes the number about something else: "growth accounted for {{N1}}". */
const OTHER_VERB = /(?<!\p{L})(?:offset|account|contribut|explain|cushion|soften|outweigh|compensat|despite|against)\p{L}*/iu;
const wordsIn = (s: string): number => s.match(/\p{L}+/gu)?.length ?? 0;

/** The direction word a number belongs to: the nearest before it ("fell by about {{N1}}"), or right after ("{{N1}} lower"). */
function directionFor(clause: string, start: number, end: number): { readonly sign: number; readonly to: boolean } | undefined {
  const words = directionWords(clause);
  const before = words.filter((w) => w.end <= start).at(-1);
  if (before) {
    const between = clause.slice(before.end, start);
    if (wordsIn(between) <= 6 && !OTHER_VERB.test(between))
      return { sign: before.sign, to: /(?<!\p{L})(?:to|до)\s+(?:about\s+|around\s+|just\s+)?$/iu.test(between) };
  }
  const rest = clause.slice(end);
  // "{{N1}} above March", and Uzbek "{{N1}} ga oshdi", which is "by" or "to".
  const beside = /^\s*(above|below)(?!\p{L})/iu.exec(rest)?.[1];
  if (beside) return { sign: beside.toLowerCase() === "below" ? -1 : 1, to: false };
  const after = words.find((w) => w.start >= end);
  if (after && /^\s*ga\s+$/iu.test(clause.slice(end, after.start))) return { sign: after.sign, to: true };
  return after && wordsIn(clause.slice(end, after.start)) <= 1 ? { sign: after.sign, to: false } : undefined;
}

const PLACEHOLDER = /\{\{(N\d+)\}\}/g;
const named = (sign: number): string => (sign < 0 ? "of a fall" : "of a rise");

function wrongDirection(text: string, facts: ReadonlyMap<string, Fact>): string | undefined {
  for (const clause of unquoted(text).split(CLAUSE)) {
    for (const m of clause.matchAll(PLACEHOLDER)) {
      const id = m[1] ?? "";
      const said = directionFor(clause, m.index, m.index + m[0].length);
      if (!said) continue;
      const own = signsOf(facts.get(id), facts);
      // "from {{A}} to {{B}}" is held to its own two numbers (wrongOrder), not to other changes into B.
      const signs = own.length || !said.to || /\bfrom\s+\{\{/i.test(clause) ? own : signsInto(id, facts);
      if (signs.length && !signs.includes(said.sign)) return `the direction word ${named(said.sign)} disagrees with {{${id}}}`;
    }
  }
  return undefined;
}

const SENTENCE = /[;.!?()]|\s(?:and|to|then|while|but|whereas|versus|vs|than|above|below|up from|down from|и|а|но|va|lekin)\s/iu;

// A next word that is a period on its own: "since January", but not "since the price increase in February".
const PERIOD_NEXT = "\\s+(?:\\p{Lu}\\p{L}+|\\d{4}-\\d{2})(?:\\s+\\d{4})?\\s*(?:[,.;!?)]|$)";
/** An event told beside the number, up to the next comma or number: the month in it dates the event. */
const EVENT = new RegExp(
  `(?<!\\p{L})(?:after|following|since|before|despite|После|после|С момента|с момента)(?!${PERIOD_NEXT})(?=\\s)[^,;.!?(){}]*|[^,;.!?(){}]*(?<!\\p{L})(?:keyin|so'ng|buyon)(?!\\p{L})`,
  "gu",
);
/** Capitalised at the start of a sentence, the same words. */
const OPENING_EVENT = new RegExp(`^\\s*(?:After|Following|Since|Before|Despite)(?!${PERIOD_NEXT})(?=\\s)[^,;.!?(){}]*`, "u");
const BETWEEN = /\bbetween\s+([^,{}]{3,20}?)\s+and\s+/giu;

/** A part that is only a date ("In June 2026"), or one that goes on from the part before (", by {{N1}}", ", down {{N1}}"). */
const ONLY_A_DATE = /^\s*(?:in|during|for|as of|в|во|за)\s+[^,{}]{1,30}$/iu;
const GOES_ON = /^\s*(?:by|down|up|at|to|from|an?|or|на|до)\s/iu;
/** "fell {{N1}} in March": a change happened in its own month, not in the one it is measured from. */
const HAPPENED_IN = /\b(?:in|during)\s+(?:early |late |mid-)?(?:\p{Lu}\p{L}+|\d{4}-\d{2}|Q[1-4])/u;
const COMPARED = /\b(?:from|since|after|between|compared|against|over|through)\b/iu;

function wrongPeriod(text: string, facts: ReadonlyMap<string, Fact>): string | undefined {
  const plain = unquoted(text)
    .replace(BETWEEN, "between in $1 – in ")
    .split(/(?<=[.!?])\s/)
    .map((t) => t.replace(OPENING_EVENT, " ").replace(EVENT, " "));
  for (const sentence of plain.flatMap((t) => t.split(SENTENCE))) {
    let before: { readonly said: Named[]; readonly part: string } | undefined;
    for (const part of sentence.split(",")) {
      const own = namedPeriods(part);
      const carried = !own.length && before && (ONLY_A_DATE.test(before.part) || /between in/.test(before.part) || GOES_ON.test(part));
      const said = carried && before ? before.said : own;
      const where = carried && before ? `${before.part} ${part}` : part;
      if (own.length) before = { said: own, part };
      if (!said.length) continue;
      const happened = HAPPENED_IN.test(where) && !COMPARED.test(where);
      for (const id of placeholders(part)) {
        const f = facts.get(id);
        if (!f) continue;
        const change = ["delta", "pct_change", "abs"].includes(f.computation.fn ?? "");
        const periods = happened && change && ownPeriod(f).length ? ownPeriod(f) : periodsOf(f, facts);
        if (about(said, periods) === false) return `the period named beside {{${id}}} is not its period`;
      }
    }
  }
  return undefined;
}

/** "from A to B", "to B from A", Russian "с A до B" and Uzbek "A dan B ga": `a` and `b` are the earlier and later level. */
const N = "\\{\\{(N\\d+)\\}\\}";
const PAIR = new RegExp(
  [
    `\\bfrom\\s+${N}(?:(?!\\bfrom\\b).)*?\\bto\\s+${N}`,
    `\\bto\\s+${N}(?:(?!\\bto\\b).)*?\\bfrom\\s+${N}`,
    `(?<!\\p{L})с\\s+${N}[^{}]*?(?<!\\p{L})до\\s+${N}`,
    `${N}\\s+dan\\s[^{}]*?${N}\\s+ga(?!\\p{L})`,
  ].join("|"),
  "giu",
);

/** Every "from A to B" (and "to B from A"): A is the earlier level, and the direction word of its clause agrees with B − A. */
function wrongOrder(text: string, facts: ReadonlyMap<string, Fact>): string | undefined {
  for (const sentence of unquoted(text).split(/[;.!?]/)) {
    let done = 0;
    for (const m of sentence.matchAll(PAIR)) {
      const lead = sentence.slice(done, m.index);
      done = m.index + m[0].length;
      const [a, b] = [m[1] ?? m[4] ?? m[5] ?? m[7], m[2] ?? m[3] ?? m[6] ?? m[8]].map((id) => facts.get(id ?? ""));
      if (!a || !b || CHANGE_FNS.has(a.computation.fn ?? "") || CHANGE_FNS.has(b.computation.fn ?? "")) continue;
      const [pa, pb] = [labelPeriod(a.label), labelPeriod(b.label)];
      if (pa && pb && pa > pb) return `before and after are swapped: {{${a.id}}} is later than {{${b.id}}}`;
      // The word of the pair's own clause ("revenue rose from …"), else one in apposition ("from … to …, a rise").
      const own = directionWords(lead.split(CLAUSE).at(-1) ?? "");
      // An Uzbek verb follows its numbers.
      const next = m[7] ? /^[^,.;(){}]*/u : /^[\s,(—–-]*an?\s[^,.;(){}]{0,40}/iu;
      const said = own.length ? own : directionWords(next.exec(sentence.slice(done))?.[0] ?? "");
      const signs = new Set(said.map((w) => w.sign));
      if (signs.size === 1 && a.value !== b.value && !signs.has(b.value < a.value ? -1 : 1))
        return `the direction word disagrees with {{${a.id}}} to {{${b.id}}}`;
    }
  }
  return undefined;
}

/** The reason a text says something its numbers do not show, else undefined. */
export function meaningProblem(text: string, facts: ReadonlyMap<string, Fact>): string | undefined {
  const plain = plainApostrophes(text);
  return wrongOrder(plain, facts) ?? wrongDirection(plain, facts) ?? wrongPeriod(plain, facts);
}
