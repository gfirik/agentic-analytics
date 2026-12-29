// The months and quarters a text names (EN, RU, UZ) against the periods its facts were measured for (agent-and-verifier §7).
import { labelPeriod } from "@agentic-analytics/agent";
import type { Fact } from "@agentic-analytics/schema";

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
/** Russian and Uzbek months take endings ("в апреле", "aprelda"), so they are matched by stem. */
const MONTH_STEMS = [
  "январ|yanvar",
  "феврал|fevral",
  "март|mart(?:da|dagi|dan|ni|ning|gacha)?(?!\\p{L})",
  "апрел|aprel",
  "ма[йяе](?!\\p{L})|may(?:da|dagi|dan)(?!\\p{L})|may\\s+oyi",
  "июн|iyun",
  "июл|iyul",
  "август|avgust",
  "сентябр|sent[ya]+br",
  "октябр|okt[ya]+br",
  "ноябр|noyabr",
  "декабр|dekabr",
];

export const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SHORT_NAMES = "Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec";
const SHORT_MONTH = new RegExp(
  `(?<!\\p{L})(${SHORT_NAMES})\\.?\\s+(\\d{4})|(?<=\\b(?:in|since|until|from|to|by|after|before)\\s)(${SHORT_NAMES})(?!\\p{L})(?:\\.?\\s+(\\d{4}))?`,
  "gu",
);
const ORDINALS = ["first", "second", "third", "fourth"];

export interface Named {
  readonly year?: number;
  readonly month?: number;
  readonly quarter?: number;
}

/** The months and quarters a text names; "may" is a month only next to a year or after in/since/until/from/to. */
export function namedPeriods(text: string): Named[] {
  const out: Named[] = [];
  const add = (p: Named) => out.push(p);
  for (const m of text.matchAll(/(?<![\d-])(\d{4})-(\d{2})(?!\d)/g)) add({ year: Number(m[1]), month: Number(m[2]) });
  for (const m of text.matchAll(/(?<![\d-])(\d{4})[- ]Q([1-4])/g)) add({ year: Number(m[1]), quarter: Number(m[2]) });
  for (const m of text.matchAll(/(?<!\d{4}[- ])\bQ([1-4])\b(?:\s+(\d{4}))?/g))
    add({ quarter: Number(m[1]), ...(m[2] ? { year: Number(m[2]) } : {}) });
  for (const m of text.matchAll(/\b(first|second|third|fourth) quarter\b(?:(?:\s+of)?\s+(\d{4}))?/giu))
    add({ quarter: ORDINALS.indexOf((m[1] ?? "").toLowerCase()) + 1, ...(m[2] ? { year: Number(m[2]) } : {}) });
  // A short name is a month beside a year or after a preposition: "Jan" is a person too.
  for (const m of text.matchAll(SHORT_MONTH)) {
    const year = m[2] ?? m[4];
    add({ month: SHORT.indexOf((m[1] ?? m[3] ?? "").slice(0, 3)) + 1, ...(year ? { year: Number(year) } : {}) });
  }
  for (const [i, name] of MONTHS.entries()) {
    const re = new RegExp(`(?<!\\p{L})(${name})(?!\\p{L})(?:\\s+\\d{1,2}(?!\\d),?)?(?:\\s+(\\d{4}))?`, "giu");
    for (const m of text.matchAll(re)) {
      const year = m[2] ? Number(m[2]) : undefined;
      if (name === "may" && !year && !/(?:^|\s)(?:in|since|until|from|to)\s$/i.test(text.slice(0, m.index))) continue;
      add({ month: i + 1, ...(year ? { year } : {}) });
    }
  }
  for (const [i, stem] of MONTH_STEMS.entries()) if (new RegExp(`(?<!\\p{L})(?:${stem})`, "iu").test(text)) add({ month: i + 1 });
  return out;
}

const parsed = (period: string): Named | undefined => {
  const month = /^(\d{4})-(\d{2})/.exec(period);
  if (month) return { year: Number(month[1]), month: Number(month[2]) };
  const quarter = /^(\d{4})-Q([1-4])$/.exec(period);
  return quarter ? { year: Number(quarter[1]), quarter: Number(quarter[2]) } : undefined;
};

/** A fact's own period and, for a derived one, its inputs' periods (a change is about both months). */
export function periodsOf(f: Fact, facts: ReadonlyMap<string, Fact>): Named[] {
  // Two steps down: the size of a change, the change, its two months.
  const inputs = (x: Fact) => (x.computation.inputs ?? []).flatMap((id) => facts.get(id) ?? []);
  const near = inputs(f);
  return [f, ...near, ...near.flatMap(inputs)].flatMap(ownPeriod);
}

/** The period a fact is labelled with: for a change, the month it happened in and not the one it is measured from. */
export const ownPeriod = (f: Fact): Named[] => {
  const p = parsed(labelPeriod(f.label) ?? "");
  return p ? [p] : [];
};

/**
 * Whether a named month or quarter can be compared with the period, and if so whether they agree. A quarter holds its
 * three months; a month says nothing about a whole quarter.
 */
function agrees(named: Named, period: Named): boolean | undefined {
  if (named.month !== undefined && period.month === undefined) return undefined;
  const quarter = period.quarter ?? Math.ceil((period.month ?? 0) / 3);
  const same = named.month !== undefined ? named.month === period.month : named.quarter === quarter;
  return same && (named.year === undefined || named.year === period.year);
}

/** Whether what a text names is about one of these periods; undefined when nothing can be compared. */
export function about(named: readonly Named[], periods: readonly Named[]): boolean | undefined {
  const compared = named.flatMap((n) => periods.map((p) => agrees(n, p))).filter((x) => x !== undefined);
  return compared.length ? compared.includes(true) : undefined;
}
