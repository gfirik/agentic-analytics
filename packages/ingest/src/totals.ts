// Which rows are the file's own total and subtotal rows (ingestion spec §3.4).
import { monthNumber } from "./months.ts";
import { columnDecimal, parseNumber } from "./numbers.ts";
import type { Cell } from "./types.ts";

/** Words no customer or product is named after: the row is a total whatever it holds. */
const ALWAYS =
  /^(?:grand\s+total|sub\s*-?\s*totals?|итого(?:вая|вый|вое)?|всего|итог|общий\s+итог)(?![\p{L}])|(?<![\p{L}])итог$|^(?:(?:начальное|конечное|входящее|исходящее)\s+сальдо|сальдо\s+на\s+(?:начало|конец)|обороты\s+за\s+(?:период|день|месяц)|(?:opening|closing)\s+balance)(?![\p{L}])/iu;
const BARE = /^(?:totals?|jami|sum|summa)\s*[:.]?$/i;
/** Columns whose total row is not the sum of the rows: rates, prices, averages, balances, numbers that label. */
export const NOT_ADDITIVE =
  /price|preis|unit[ _]?cost|(?<!\p{L})per(?!\p{L})|за\s+(?:ед|шт)|(?<!\p{L})rate|percent|share|avg|average|balance|year|code|\bid\b|№|%|цена|курс|средн|остат|сальдо|доля|процент|код|год|narx|qoldiq|o'?rtacha|ulush|yil/iu;

/** "Total for March", "Total: North", "Total 2026": no customer is called that. */
const OF_SOMETHING = /^(?:totals?|jami|sum|summa)\s*(?:[:([–—,-]|(?:for|of)(?![\p{L}])|\d+\s*$)/iu;
/** "Total revenue", "Total for March", "Total: North", "Total 2026": a total, unless the row is dated like the others. */
const QUALIFIED =
  /^(?:totals?|jami|sum|summa)\s*(?:[:([–—,-]|(?:for|of|by|all|sales|revenue|amount|orders|qty|quantity|units|costs?|expenses|income|month|monthly|quarter|year|annual|ytd|net|gross|paid|due|vat|tax)(?![\p{L}])|\d)/iu;
/** "Total Energies", "North Total": a total only when the row behaves like one. */
const UNSURE = /^(?:totals?|jami|sum|summa)(?![\p{L}])|(?<![\p{L}])(?:totals?|jami)$/iu;

export type TotalLabel = "yes" | "likely" | "maybe" | "no";

export function totalLabel(raw: string): TotalLabel {
  const s = raw.trim();
  if (ALWAYS.test(s) || BARE.test(s)) return "yes";
  if (!UNSURE.test(s)) return "no";
  return QUALIFIED.test(s) || monthNumber(s.split(/\s+/)[1] ?? "") ? "likely" : "maybe";
}

const DATE_LIKE = /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}/;
export const isDate = (c: Cell | undefined): boolean => c?.t === "d" || (typeof c?.v === "string" && DATE_LIKE.test(c.v.trim()));

const STRENGTH: Readonly<Record<TotalLabel, number>> = { no: 0, maybe: 1, likely: 2, yes: 3 };

/** What the row's labels say: the strongest reading among its first two texts that are not dates ("North | Total"). */
export function rowTotal(cells: readonly (Cell | undefined)[]): { readonly verdict: TotalLabel; readonly label: string } {
  const texts = cells.slice(0, 3).flatMap((c) => (c?.t === "s" && typeof c.v === "string" && filled(c) && !isDate(c) ? [c.v.trim()] : []));
  return texts
    .slice(0, 2)
    .map((label) => ({ verdict: totalLabel(label), label }))
    .reduce((a, b) => (STRENGTH[b.verdict] > STRENGTH[a.verdict] ? b : a), { verdict: "no", label: "" });
}

const filled = (c: Cell | undefined): boolean => c?.v !== null && c?.v !== undefined && String(c.v).trim() !== "";
const EXACT = 1e-9;

/** Running column sums of a run of rows, so each check is one pass over the row's cells. */
class Sums {
  readonly sum: number[] = [];
  readonly words = new Set<string>();
  rows = 0;
  add(cells: readonly (Cell | undefined)[], amounts: readonly (number | undefined)[]): void {
    this.rows++;
    amounts.forEach((v, i) => {
      if (v !== undefined) this.sum[i] = (this.sum[i] ?? 0) + v;
    });
    for (const c of cells) if (typeof c?.v === "string") this.words.add(c.v.trim().toLowerCase());
  }
  /**
   * Every number of the row is the sum of its column over these rows; columns that never add up (`skip`: an average
   * price) are not asked. `rounded` allows for a total written with fewer
   * decimals than its rows (half its last digit, and half a cent a row), never more than a thousandth of the sum.
   */
  matches(amounts: readonly (number | undefined)[], rounded: boolean, skip: ReadonlySet<number>): boolean {
    let numbers = 0;
    for (const [i, v] of amounts.entries()) {
      if (v === undefined || skip.has(i)) continue;
      numbers++;
      const s = this.sum[i] ?? 0;
      const digit = Number.isInteger(v) ? 0.5 : Number.isInteger(Math.round(v * 1e6) / 1e5) ? 0.05 : 0.005;
      const slack = rounded ? Math.min(digit + 0.005 * this.rows, 0.001 * Math.abs(s)) : 0;
      if (Math.abs(v - s) > slack + EXACT * Math.max(1, Math.abs(s))) return false;
    }
    return numbers > 0;
  }
}

/** Each cell's amount: a number, or a text that writes one in the table's own style. */
function amountsOf(rows: readonly (readonly (Cell | undefined)[])[]): (number | undefined)[][] {
  const isNumberText = (c: Cell | undefined): c is Cell => c?.t === "s" && /\d/.test(String(c.v)) && !isDate(c);
  const { decimal } = columnDecimal(rows.flatMap((r) => r.filter(isNumberText).map((c) => String(c.v))));
  return rows.map((r) =>
    r.map((c) => (typeof c?.v === "number" ? c.v : isNumberText(c) ? parseNumber(String(c.v), decimal)?.value : undefined)),
  );
}

/**
 * Total and subtotal rows. A total word as the label is one. A label that likely is one ("Total revenue") is, unless the
 * row carries a date like the detail rows do or, in a table without dates, neither adds up nor ends the table. A label a
 * name can start with, and a row with no first cell, are totals only when the row behaves like one: it has no date where
 * the others have, or its numbers equal the sums of the rows above, since the previous total or of all detail rows. A
 * dated row with an empty first cell is a detail row under a merged label.
 */
export function totalFlags(rows: readonly (readonly (Cell | undefined)[])[], names: readonly string[] = []): boolean[] {
  const flags: boolean[] = [];
  const dateColumns = (rows[0] ?? []).map((_, i) => i).filter((i) => rows.filter((r) => isDate(r[i])).length * 2 > rows.length);
  const skip = new Set(names.flatMap((n, i) => (NOT_ADDITIVE.test(n) ? [i] : [])));
  const amounts = amountsOf(rows);
  let since = new Sums();
  const all = new Sums();
  for (const [k, cells] of rows.entries()) {
    const { verdict, label } = rowTotal(cells);
    const own = amounts[k] ?? [];
    const dated = dateColumns.some((i) => isDate(cells[i]));
    // The label itself may stand in the date column ("Total January").
    const undated = dateColumns.length > 0 && dateColumns.every((i) => !filled(cells[i]) || String(cells[i]?.v).trim() === label);
    const adds = (rounded: boolean) =>
      (since.rows >= 2 && since.matches(own, rounded, skip)) || (all.rows >= 2 && all.matches(own, rounded, skip));
    // "North Total" under rows whose region is North: one row is enough to add up.
    const ofSection = () => since.words.has(label.replace(UNSURE, "").trim().toLowerCase()) && since.matches(own, true, skip);
    const ends = () => k === rows.length - 1 || OF_SOMETHING.test(label) || monthNumber(label.split(/\s+/)[1] ?? "") !== undefined;
    const total =
      verdict === "yes" ||
      (verdict === "no"
        ? !filled(cells[0]) && !dated && adds(false)
        : undated || (verdict === "likely" && !dated && ends()) || adds(true) || ofSection());
    flags.push(total);
    if (total) since = new Sums();
    else {
      since.add(cells, own);
      all.add(cells, own);
    }
  }
  return flags;
}
