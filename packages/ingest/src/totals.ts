// Which rows are the file's own total and subtotal rows (ingestion spec §3.4).
import { monthNumber } from "./months.ts";
import type { Cell } from "./types.ts";

/** Words no customer or product is named after: the row is a total whatever it holds. */
const ALWAYS = /^(?:grand\s+total|sub\s*-?\s*totals?|итого(?:вая|вый|вое)?|всего|итог|общий\s+итог)(?![\p{L}])|(?<![\p{L}])итог$/iu;
const BARE = /^(?:totals?|jami|sum|summa)\s*[:.]?$/i;
/** "Total revenue", "Total for March", "Total: North", "Total 2026". */
const QUALIFIED =
  /^(?:totals?|jami|sum|summa)\s*(?:[:([–—,-]|(?:for|of|by|all|sales|revenue|amount|orders|qty|quantity|units|costs?|expenses|income|month|monthly|quarter|year|annual|ytd|net|gross|paid|due|vat|tax)(?![\p{L}])|\d)/iu;
/** "Total Energies", "North Total": a total only when the row behaves like one. */
const UNSURE = /^(?:totals?|jami|sum|summa)(?![\p{L}])|(?<![\p{L}])(?:totals?|jami)$/iu;

export type TotalLabel = "yes" | "maybe" | "no";

export function totalLabel(raw: string): TotalLabel {
  const s = raw.trim();
  if (ALWAYS.test(s) || BARE.test(s) || QUALIFIED.test(s)) return "yes";
  if (!UNSURE.test(s)) return "no";
  return monthNumber(s.split(/\s+/)[1] ?? "") ? "yes" : "maybe";
}

const DATE_LIKE = /^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}/;
const isDate = (c: Cell | undefined): boolean => c?.t === "d" || (typeof c?.v === "string" && DATE_LIKE.test(c.v.trim()));

/** The row's label: the first text among its first two cells that is not a date. */
export function rowLabel(cells: readonly (Cell | undefined)[]): string | undefined {
  const c = cells.slice(0, 2).find((x) => x?.t === "s" && typeof x.v === "string" && x.v.trim() !== "" && !isDate(x));
  return c ? String(c.v).trim() : undefined;
}

const filled = (c: Cell | undefined): boolean => c?.v !== null && c?.v !== undefined && String(c.v).trim() !== "";

/** Running column sums of a run of rows, so each check is one pass over the row's cells. */
class Sums {
  readonly sum: number[] = [];
  readonly words = new Set<string>();
  rows = 0;
  add(cells: readonly (Cell | undefined)[]): void {
    this.rows++;
    cells.forEach((c, i) => {
      if (typeof c?.v === "number") this.sum[i] = (this.sum[i] ?? 0) + c.v;
      else if (typeof c?.v === "string") this.words.add(c.v.trim().toLowerCase());
    });
  }
  /** Every number of the row is the sum of its column over these rows. */
  matches(cells: readonly (Cell | undefined)[]): boolean {
    let numbers = 0;
    for (const [i, c] of cells.entries()) {
      if (typeof c?.v !== "number") continue;
      numbers++;
      const s = this.sum[i] ?? 0;
      if (Math.abs(c.v - s) > 1e-9 * Math.max(1, Math.abs(s))) return false;
    }
    return numbers > 0;
  }
}

/**
 * Total and subtotal rows: a total word as the label, or — for a word a name can start with, or an empty first cell —
 * numbers that equal the column sums of the rows above since the previous total (or of all detail rows).
 */
export function totalFlags(rows: readonly (readonly (Cell | undefined)[])[]): boolean[] {
  const flags: boolean[] = [];
  const dateColumns = (rows[0] ?? []).map((_, i) => i).filter((i) => rows.filter((r) => isDate(r[i])).length * 2 > rows.length);
  let since = new Sums();
  const all = new Sums();
  for (const cells of rows) {
    const label = rowLabel(cells);
    const word = label === undefined ? "no" : totalLabel(label);
    const adds = () => (since.rows >= 2 && since.matches(cells)) || (all.rows >= 2 && all.matches(cells));
    let total = word === "yes";
    if (word === "maybe") {
      // "North Total" under rows whose region is North: one row is enough to add up.
      const name = (label ?? "").replace(UNSURE, "").trim().toLowerCase();
      total = dateColumns.some((i) => !filled(cells[i])) || adds() || (since.words.has(name) && since.matches(cells));
    } else if (word === "no" && !filled(cells[0])) total = adds();
    flags.push(total);
    if (total) since = new Sums();
    else {
      since.add(cells);
      all.add(cells);
    }
  }
  return flags;
}
