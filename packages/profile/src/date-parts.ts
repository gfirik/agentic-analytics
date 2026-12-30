// A date written across columns: "Day | Month | Year", or a month's name beside a year (docs/specs/semantics.md §2.1
// "Period parts"). Whole-number year and month columns alone stay as they are: roles/period.ts reads those as a period.
import { type Cell, monthNumber } from "@agentic-analytics/ingest";
import { headerTokens } from "./roles/header.ts";

const words = (s: string): ReadonlySet<string> => new Set(s.split(" "));
/** The last language list of each: Indonesian, Spanish, Portuguese, French, German, Italian, Turkish. */
export const YEAR_WORDS = words("year yr год yil tahun año ano année annee jahr anno yıl");
export const MONTH_WORDS = words("month mon месяц oy bulan mes mês mois monat mese ay");
const DAY_WORDS = words("day день kun hari día dia jour tag giorno gün gun");
export const YEAR_RANGE = { min: 1900, max: 2100 } as const;

/** A part's number: a whole number in its range, or a month's name. */
const partOf =
  (min: number, max: number, named = false) =>
  (c: Cell | undefined): number | undefined => {
    const text = String(c?.v ?? "").trim();
    const n = named && !/^\d/.test(text) ? monthNumber(text) : /^\d{1,4}$/.test(text) ? Number(text) : undefined;
    return n !== undefined && n >= min && n <= max ? n : undefined;
  };
const YEAR = partOf(YEAR_RANGE.min, YEAR_RANGE.max);
const MONTH = partOf(1, 12, true);
const DAY = partOf(1, 31);

export interface DateParts {
  /** Positions of the year, month and, when there is one, day columns. */
  readonly from: readonly number[];
  /** The ISO date of a row (the 1st without a day column); undefined for one that is no date, such as 31 February. */
  readonly dateOf: (cells: readonly (Cell | undefined)[]) => string | undefined;
}

const filled = (c: Cell | undefined) => c !== undefined && c.v !== null && String(c.v).trim() !== "";

/** The parts of a table's date, when its columns name them and every value fits; for a table with no date column. */
export function dateParts(labels: readonly string[], columns: readonly (readonly (Cell | undefined)[])[]): DateParts | undefined {
  const find = (names: ReadonlySet<string>, read: (c: Cell | undefined) => number | undefined) => {
    const i = labels.findIndex((label, at) => {
      const cells = (columns[at] ?? []).filter(filled);
      return headerTokens(label).some((t) => names.has(t)) && cells.length > 0 && cells.every((c) => read(c) !== undefined);
    });
    return i < 0 ? undefined : i;
  };
  const [year, month, day] = [find(YEAR_WORDS, YEAR), find(MONTH_WORDS, MONTH), find(DAY_WORDS, DAY)];
  if (year === undefined || month === undefined || year === month || day === year || day === month) return undefined;
  const numbered = (columns[month] ?? []).every((c) => !filled(c) || /^\d/.test(String(c?.v).trim()));
  if (day === undefined && numbered) return undefined;
  return {
    from: [year, month, ...(day === undefined ? [] : [day])],
    dateOf: (cells) => {
      const [y, m, d] = [YEAR(cells[year]), MONTH(cells[month]), day === undefined ? 1 : DAY(cells[day])];
      if (y === undefined || m === undefined || d === undefined) return undefined;
      const date = new Date(Date.UTC(y, m - 1, d));
      return date.getUTCDate() === d ? date.toISOString().slice(0, 10) : undefined;
    },
  };
}

/** Whether a column's values are all months' names: the time itself, never a group a change can come from. */
export const namesMonths = (values: readonly string[]): boolean => values.length > 1 && values.every((v) => monthNumber(v) !== undefined);
