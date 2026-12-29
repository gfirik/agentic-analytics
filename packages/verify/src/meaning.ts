// What a sentence says about its numbers (agent-and-verifier §7): number words, direction words against the sign of
// the fact in the same clause, named periods against the fact's period, and swapped before/after. All deterministic.
// Quoted text is someone else's words and is never judged here.
import { labelPeriod } from "@agentic-analytics/agent";
import { type Fact, placeholders } from "@agentic-analytics/schema";

/** The text without its quotations. */
export const unquoted = (text: string): string => text.replace(/“[^”]*”|"[^"]*"/g, " ");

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
  /(?<![\p{L}'])(?:zero|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|billions?|dozens?|half|halved|halves|halving|double[ds]?|doubling|triple[ds]?|tripling|quadrupled|twice|thrice|(?:a|one) (?:third|quarter|fifth) of|два|две|три|четыре|пять|десять|сто|вдвое|втрое|половин\p{L}*|ikki|uch|to'rt|besh|yarmi)(?![\p{L}'])/iu;

/** The first number written as a word outside quotations, if any. */
export const numberWord = (text: string): string | undefined => NUMBER_WORDS.exec(unquoted(text).replace(ALLOWED, " "))?.[0];

const word = (list: string) => new RegExp(`(?<![\\p{L}])(?:${list})(?![\\p{L}])`, "iu");
const DOWN = word(
  "fell|falls?|falling|dropp?(?:ed|ing|s)?|declin(?:e|ed|es|ing)|decreas(?:e|ed|es|ing)|shrank|shrunk|lost|down|упал\\p{L}*|снизил\\p{L}*|сократил\\p{L}*|kamaydi|tushdi",
);
const UP = word(
  "rose|rises?|risen|rising|grew|grown|grows|growth|increas(?:e|ed|es|ing)|climbed|jumped|surged|gained|up|вырос\\p{L}*|увеличил\\p{L}*|oshdi|o'sdi|ko'paydi",
);
/** "made up" is a share, and "a price increase" is an event, not the direction of the number beside it. */
const NOT_A_DIRECTION = /\bmade up\b|\b(?:price|cost)s?[ -](?:increase|rise|cut|drop)s?\b/giu;

const CLAUSE =
  /[;,.!?()—]|\s(?:and|while|but|whereas|after|because|as|when|with|following|followed|amid|despite|before|since|coincid\p{L}*|alongside|around|versus|vs|than|и|но|а|после)\s/iu;

/** Signed changes: their sign is the direction. Anything else is a level, which has none. */
const CHANGE_FNS = new Set(["delta", "pct_change", "theil_sen", "share_shift", "pvm.v1", "pvm_margin.v1", "ratemix.v1"]);

/** The direction a fact stands for: a change's sign, or for a magnitude (`abs`) the sign of what it is the size of. */
function directionOf(f: Fact | undefined, facts: ReadonlyMap<string, Fact>): { sign: number; magnitude: boolean } | undefined {
  if (!f) return undefined;
  if (f.computation.fn === "abs") {
    const of = facts.get(f.computation.inputs?.[0] ?? "");
    return of ? { sign: Math.sign(of.value), magnitude: true } : undefined;
  }
  return CHANGE_FNS.has(f.computation.fn ?? "") ? { sign: Math.sign(f.value), magnitude: false } : undefined;
}

function wrongDirection(text: string, facts: ReadonlyMap<string, Fact>): string | undefined {
  for (const clause of unquoted(text).replace(NOT_A_DIRECTION, " ").split(CLAUSE)) {
    const down = DOWN.test(clause);
    if (down === UP.test(clause)) continue;
    for (const id of placeholders(clause)) {
      const d = directionOf(facts.get(id), facts);
      if (d && d.sign !== 0 && d.sign !== (down ? -1 : 1))
        return `the direction word ${down ? "of a fall" : "of a rise"} disagrees with {{${id}}}`;
    }
  }
  return undefined;
}

// ── Periods ────────────────────────────────────────────────────────────────────────────────────────────

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const RU_MONTHS = ["январ", "феврал", "март", "апрел", "ма[йяе](?!\\p{L})", "июн", "июл", "август", "сентябр", "октябр", "ноябр", "декабр"];

interface Named {
  readonly year?: number;
  readonly month?: number;
  readonly quarter?: number;
}

/** The months and quarters a text names; "may" is a month only next to a year or after in/since/until/from/to. */
function namedPeriods(text: string): Named[] {
  const out: Named[] = [];
  const add = (p: Named) => out.push(p);
  for (const m of text.matchAll(/(?<![\d-])(\d{4})-(\d{2})(?!\d)/g)) add({ year: Number(m[1]), month: Number(m[2]) });
  for (const m of text.matchAll(/(?<![\d-])(\d{4})-Q([1-4])/g)) add({ year: Number(m[1]), quarter: Number(m[2]) });
  for (const [i, name] of MONTHS.entries()) {
    const re = new RegExp(`(?<!\\p{L})(${name})(?!\\p{L})(?:\\s+\\d{1,2}(?!\\d),?)?(?:\\s+(\\d{4}))?`, "giu");
    for (const m of text.matchAll(re)) {
      const year = m[2] ? Number(m[2]) : undefined;
      if (name === "may" && !year && !/(?:^|\s)(?:in|since|until|from|to)\s$/i.test(text.slice(0, m.index))) continue;
      add({ month: i + 1, ...(year ? { year } : {}) });
    }
  }
  for (const [i, stem] of RU_MONTHS.entries()) if (new RegExp(`(?<!\\p{L})${stem}`, "iu").test(text)) add({ month: i + 1 });
  return out;
}

const parsed = (period: string): Named | undefined => {
  const month = /^(\d{4})-(\d{2})/.exec(period);
  if (month) return { year: Number(month[1]), month: Number(month[2]) };
  const quarter = /^(\d{4})-Q([1-4])$/.exec(period);
  return quarter ? { year: Number(quarter[1]), quarter: Number(quarter[2]) } : undefined;
};

/** A fact's own period and, for a derived one, its inputs' periods (a change is about both months). */
function periodsOf(f: Fact, facts: ReadonlyMap<string, Fact>): string[] {
  // Two steps down: the size of a change, the change, its two months.
  const inputs = (x: Fact) => (x.computation.inputs ?? []).flatMap((id) => facts.get(id) ?? []);
  const near = inputs(f);
  return [f, ...near, ...near.flatMap(inputs)].flatMap((x) => labelPeriod(x.label) ?? []);
}

/** Whether a named month or quarter can be compared with the period, and if so whether they agree. */
function agrees(named: Named, period: Named): boolean | undefined {
  const key = named.month !== undefined ? "month" : "quarter";
  if (period[key] === undefined) return undefined;
  return period[key] === named[key] && (named.year === undefined || named.year === period.year);
}

const SENTENCE_PART = /[;.!?()]|\s(?:and|to|while|but|whereas|versus|vs|than|up from|down from)\s/iu;

function wrongPeriod(text: string, facts: ReadonlyMap<string, Fact>): string | undefined {
  for (const part of unquoted(text).split(SENTENCE_PART)) {
    const named = namedPeriods(part);
    if (!named.length) continue;
    for (const id of placeholders(part)) {
      const f = facts.get(id);
      if (!f) continue;
      const own = periodsOf(f, facts).flatMap((p) => parsed(p) ?? []);
      const compared = named.flatMap((n) => own.map((p) => agrees(n, p))).filter((x) => x !== undefined);
      if (compared.length && !compared.includes(true)) return `the period named beside {{${id}}} is not its period`;
    }
  }
  return undefined;
}

/** "from A to B" (and "to B from A"): A is the earlier level, and a direction word agrees with B − A. */
function wrongOrder(text: string, facts: ReadonlyMap<string, Fact>): string | undefined {
  for (const sentence of unquoted(text)
    .replace(NOT_A_DIRECTION, " ")
    .split(/[;.!?]/)) {
    const forward = /\bfrom\s+\{\{(N\d+)\}\}.*?\bto\s+\{\{(N\d+)\}\}/iu.exec(sentence);
    const backward = /\bto\s+\{\{(N\d+)\}\}.*?\bfrom\s+\{\{(N\d+)\}\}/iu.exec(sentence);
    const ids = forward ? [forward[1], forward[2]] : backward ? [backward[2], backward[1]] : undefined;
    if (!ids) continue;
    const [a, b] = ids.map((id) => facts.get(id ?? ""));
    if (!a || !b || CHANGE_FNS.has(a.computation.fn ?? "") || CHANGE_FNS.has(b.computation.fn ?? "")) continue;
    const [pa, pb] = [labelPeriod(a.label), labelPeriod(b.label)];
    if (pa && pb && pa > pb) return `before and after are swapped: {{${a.id}}} is later than {{${b.id}}}`;
    const down = DOWN.test(sentence);
    if (down !== UP.test(sentence) && a.value !== b.value && b.value < a.value !== down)
      return `the direction word disagrees with {{${a.id}}} to {{${b.id}}}`;
  }
  return undefined;
}

/** The reason a text says something its numbers do not show, else undefined. */
export function meaningProblem(text: string, facts: ReadonlyMap<string, Fact>): string | undefined {
  return wrongOrder(text, facts) ?? wrongDirection(text, facts) ?? wrongPeriod(text, facts);
}
