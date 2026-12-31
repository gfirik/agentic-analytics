// A date written across columns: "Day | Month | Year", or a month's name beside a year (docs/specs/semantics.md §2.1
// "Period parts"). Whole-number year and month columns alone stay as they are: roles/period.ts reads those as a period.
import { anyMonthNumber, type Cell } from "@agentic-analytics/ingest";
import { parseDate } from "./dates.ts";
import { headerTokens } from "./roles/header.ts";

/** Year, month and day per language: a "Tag" is a day beside "Jahr" and "Monat", and a label beside "Year". */
const LANGUAGES: readonly (readonly [year: string, month: string, day: string])[] = [
  ["year yr", "month mon", "day"],
  ["год", "месяц", "день"],
  ["yil", "oy", "kun"],
  ["tahun", "bulan", "hari tanggal"],
  ["año ano", "mes mês", "día dia"],
  ["année annee", "mois", "jour"],
  ["jahr", "monat", "tag"],
  ["anno", "mese", "giorno"],
  ["yıl", "ay", "gün gun"],
];
const wordsOf = (part: 0 | 1 | 2): ReadonlySet<string> => new Set(LANGUAGES.flatMap((l) => l[part].split(" ")));
export const YEAR_WORDS = wordsOf(0);
export const MONTH_WORDS = wordsOf(1);
export const YEAR_RANGE = { min: 1900, max: 2100 } as const;

/** Years that aren't the calendar year of the row: a fiscal July 2025 may lie in 2024. */
const OTHER_YEAR = /fiscal|financial|^fy$|model|built|birth|founded|финансов|рожд|выпуск/;
/** What may stand beside the day word: "Day of month", "День месяца". "Day of week" and "Days open" are other things. */
const DAY_NOTE = new Set(["of", "the", "month", "месяца"]);

/** Fewer rows than this may well all fall in a month's first week. */
const WEEKDAY_MIN_ROWS = 30;

type Read = (c: Cell | undefined) => number | undefined;
/** A part's number: a whole number in its range, or a month's name. */
const partOf =
  (min: number, max: number, named = false): Read =>
  (c) => {
    const text = String(c?.v ?? "").trim();
    const n = named && !/^\d/.test(text) ? anyMonthNumber(text) : /^\d{1,4}$/.test(text) ? Number(text) : undefined;
    return n !== undefined && n >= min && n <= max ? n : undefined;
  };
const YEAR = partOf(YEAR_RANGE.min, YEAR_RANGE.max);
const MONTH = partOf(1, 12, true);
const DAY = partOf(1, 31);

export interface DateParts {
  /** Positions of the year, month and, when there is one, day columns. */
  readonly from: readonly number[];
  /** The ISO date of a row (the 1st without a day column); undefined for a row with no year or month. */
  readonly dateOf: (cells: readonly (Cell | undefined)[]) => string | undefined;
}

const filled = (c: Cell | undefined) => c !== undefined && c.v !== null && String(c.v).trim() !== "";

/** The parts of a table's date, when its columns name them and every value fits; for a table with no date column. */
export function dateParts(labels: readonly string[], columns: readonly (readonly (Cell | undefined)[])[]): DateParts | undefined {
  const tokens = labels.map((l) => headerTokens(l));
  const fits = (at: number, read: Read) => {
    const cells = (columns[at] ?? []).filter(filled);
    return cells.length > 0 && cells.every((c) => read(c) !== undefined);
  };
  // The barest header wins: "Year" over "Year of sale".
  const find = (names: string, read: Read, allowed: (words: readonly string[], name: string) => boolean = () => true) =>
    tokens
      .map((words, at) => ({ at, words, name: words.find((t) => names.split(" ").includes(t)) }))
      .filter(({ at, words, name }) => name !== undefined && allowed(words, name) && fits(at, read))
      .sort((a, b) => a.words.length - b.words.length || a.at - b.at)[0]?.at;

  for (const [years, months, days] of LANGUAGES) {
    const year = find(years, YEAR, (words) => !words.some((w) => OTHER_YEAR.test(w)));
    const month = find(months, MONTH, (words, name) => !words.some((w) => w !== name && days.split(" ").includes(w)));
    if (year === undefined || month === undefined || year === month) continue;
    const day = find(days, DAY, (words, name) => words.every((w) => w === name || DAY_NOTE.has(w)));
    const dateOf = (cells: readonly (Cell | undefined)[], withDay: boolean) => {
      const [y, m, d] = [YEAR(cells[year]), MONTH(cells[month]), withDay && day !== undefined ? DAY(cells[day]) : 1];
      if (y === undefined || m === undefined || d === undefined) return undefined;
      const date = new Date(Date.UTC(y, m - 1, d));
      return date.getUTCDate() === d ? date.toISOString().slice(0, 10) : undefined;
    };
    // A day that is missing, or no day of its month, on any row: the month is all that every row has.
    const rowOf = (i: number) => labels.map((_, at) => columns[at]?.[i]);
    // "Day" 1 to 7 over many rows is a weekday's number: the first week of every month and nothing after it.
    const weekday =
      day !== undefined && (columns[day] ?? []).length >= WEEKDAY_MIN_ROWS && (columns[day] ?? []).every((c) => (DAY(c) ?? 0) <= 7);
    const byDay =
      day !== undefined &&
      !weekday &&
      day !== year &&
      day !== month &&
      (columns[month] ?? []).every((_, i) => dateOf(rowOf(i), false) === undefined || dateOf(rowOf(i), true) !== undefined);
    const numbered = (columns[month] ?? []).every((c) => !filled(c) || /^\d/.test(String(c?.v).trim()));
    if (!byDay && numbered) return undefined;
    return { from: [year, month, ...(byDay && day !== undefined ? [day] : [])], dateOf: (cells) => dateOf(cells, byDay) };
  }
  return undefined;
}

/** How 1C names a document: "Реализация товаров и услуг 00001234 от 05.01.2025 12:00:00". */
const DOCUMENT_DATE = /\sот\s+(\d{1,2}\.\d{1,2}\.\d{4})(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/iu;
/** A contract is signed once and sold under for years: its date is not the sale's. */
const CONTRACT = /договор|контракт|shartnoma/iu;

/** The date in a document's name, when every row of a column has one; for a table with no date column. */
export function documentDate(labels: readonly string[], columns: readonly (readonly (Cell | undefined)[])[]): DateParts | undefined {
  const read = (c: Cell | undefined) => {
    const text = String(c?.v ?? "").trim();
    const day = CONTRACT.test(text) ? undefined : DOCUMENT_DATE.exec(text)?.[1];
    return day === undefined ? undefined : parseDate(day)?.iso;
  };
  const at = labels.findIndex((l, i) => {
    const cells = (columns[i] ?? []).filter(filled);
    return !CONTRACT.test(l) && cells.length > 0 && cells.every((c) => read(c) !== undefined);
  });
  return at < 0 ? undefined : { from: [at], dateOf: (cells) => read(cells[at]) };
}

const FULL_DATES = /(?<!\d)\d{1,2}\.\d{1,2}\.\d{4}(?!\d)|(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g;
/** A longer line is no title, and the patterns below take the square of its length. */
const MAX_TITLE = 500;
const NAMED_MONTH = /(\p{L}+)[ \u00a0]+(20\d{2})(?!\d)/gu;
/** "Январь - Март 2026", "January to March 2026": the first month has no year of its own. */
const FROM_MONTH = /(\p{L}+)[ \u00a0]*(?:[-–—,]|(?:to|and|по|и|dan)(?!\p{L}))[ \u00a0]*(?=\p{L}+[ \u00a0]+20\d{2})/giu;

/**
 * The one month a report without dates says it covers, in its title or its sheet's name: "Период: 01.01.2026 - 31.01.2026",
 * "за Январь 2026 г.". Undefined when it names more than one month: whose sales fell when can't be told then. A single
 * full date may be the day the file was printed, so only a from and a to count.
 */
export function titleMonth(titles: readonly string[]): string | undefined {
  const months = new Set<string>();
  for (const title of titles) {
    const t = title.slice(0, MAX_TITLE);
    const days = (t.match(FULL_DATES) ?? []).map((d) => parseDate(d)?.iso);
    if (days.length === 2) for (const d of days) months.add(d?.slice(0, 7) ?? "");
    // A range of months is no month.
    if ([...t.matchAll(FROM_MONTH)].some(([, word = ""]) => anyMonthNumber(word) !== undefined)) return undefined;
    for (const [, word = "", year] of t.matchAll(NAMED_MONTH)) {
      const m = anyMonthNumber(word);
      if (m !== undefined) months.add(`${year}-${String(m).padStart(2, "0")}`);
    }
  }
  const [only] = months;
  return months.size === 1 && only ? `${only}-01` : undefined;
}

/** Whether a column headed as a month holds months' names: the time itself, never a group a change can come from. */
export const namesMonths = (label: string, values: readonly string[]): boolean =>
  headerTokens(label).some((t) => MONTH_WORDS.has(t)) && values.length > 0 && values.every((v) => anyMonthNumber(v) !== undefined);
