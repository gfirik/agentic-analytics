// Months (or quarters) across the columns → one row per label and period (ingestion spec §3.5).
import { isUzbekMonth, type PeriodLabel, periodLabel } from "./months.ts";
import { columnDecimal, parseNumber } from "./numbers.ts";
import { totalLabel } from "./totals.ts";
import type { Cell, TableCheck, TableColumn, TableRow } from "./types.ts";

export interface PivotInput {
  /** The header cells of each column, top header row first. */
  readonly headers: readonly (readonly (Cell | undefined)[])[];
  /** The name each column has in the header. */
  readonly names: readonly string[];
  /** Data rows, one cell per column. */
  readonly rows: readonly { readonly row: number; readonly cells: readonly Cell[]; readonly is_total: boolean }[];
  /** Titles and notes, where a year the headers leave out may be named. */
  readonly notes: readonly string[];
  /** A1 address of a data cell and of a column's header. */
  readonly ref: (row: number, column: number) => string;
  readonly headerRef: (column: number) => string;
}

export interface Pivot {
  readonly columns: TableColumn[];
  readonly rows: TableRow[];
}

interface Period extends PeriodLabel {
  readonly column: number;
  /** The header cell that names it. */
  readonly cell: Cell;
}

const MIN_PERIODS = 3;
const EMPTY: Cell = { v: null, t: "z" };

/** What one column's header says about a period: the month from one part, the year possibly from another. */
function periodOfColumn(header: readonly (Cell | undefined)[], column: number): Period | undefined {
  const parts = header.flatMap((c): Cell[] =>
    c?.t === "s"
      ? String(c.v)
          .split(" / ")
          .map((v) => ({ v: v.trim(), t: "s" as const }))
      : c
        ? [c]
        : [],
  );
  const year = parts.map((c) => /^(20\d\d)$/.exec(String(c.v).trim())?.[1]).find(Boolean);
  for (const cell of parts) {
    if (cell.t === "d") {
      const iso = String(cell.v);
      return { column, cell, year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) };
    }
    const label = cell.t === "s" ? periodLabel(String(cell.v)) : undefined;
    if (label) return { column, cell, ...(year ? { year: Number(year) } : {}), ...label };
  }
  return undefined;
}

/** The period columns of a header: "avg" only among Uzbek months, and quarter columns not beside month columns. */
function periodColumns(headers: readonly (readonly (Cell | undefined)[])[]): Period[] {
  const found = headers.flatMap((h, i) => periodOfColumn(h, i) ?? []);
  const others = found.filter((p) => p.word !== "avg");
  const uzbek = others.some((p) => p.word && isUzbekMonth(p.word)) && !others.some((p) => p.month === 8);
  const kept = uzbek ? found : others;
  const months = kept.filter((p) => p.month !== undefined);
  return months.length >= MIN_PERIODS ? months : kept;
}

const FULL_DATE = /(?<!\d)(?:\d{1,2}[./-]\d{1,2}[./-]\d{4}|\d{4}-\d{2}-\d{2})(?!\d)/g;

/** What a file says of the day it was made. */
const PRINTED = /export|print|generat|creat|download|gedruckt|erstellt|выгруж|выгрузк|сформир|распечат|печат|создан|yuklan|chop etil/i;

/** The one year the titles and headers name, if the months that lack a year run forward inside it. */
function sharedYear(input: PivotInput, periods: readonly Period[]): number | undefined {
  const headerText = input.headers.flatMap((h) => h.map((c) => (c?.t === "s" || c?.t === "n" ? String(c.v) : "")));
  // One full date in a title may be when the file was printed: it says so, or it falls before the last month shown.
  const last = Math.max(0, ...periods.map((p) => p.month ?? 0));
  const printed = (t: string) => {
    const [date, second] = t.match(FULL_DATE) ?? [];
    if (!date || second) return false;
    const month = Number(/^\d{4}/.test(date) ? date.slice(5, 7) : date.split(/[./-]/)[1]);
    return PRINTED.test(t) || month < last;
  };
  const said = [...input.notes, ...headerText].map((t) => (printed(t) ? t.replace(FULL_DATE, " ") : t));
  const years = new Set(said.flatMap((t) => t.match(/(?<!\d)20\d{2}(?!\d)/g) ?? []));
  const months = periods.filter((p) => p.year === undefined).map((p) => p.month);
  const forward = months.every((m, i) => m !== undefined && (i === 0 || m > (months[i - 1] ?? 0)));
  return years.size === 1 && forward ? Number([...years][0]) : undefined;
}

const periodCell = (p: Period, year: number | undefined): Cell => {
  const y = p.year ?? year;
  return p.month !== undefined && y !== undefined ? { v: `${y}-${String(p.month).padStart(2, "0")}-01`, t: "d" } : p.cell;
};

/** The cells' amounts, text written in the sheet's own number style included; anything else counts as nothing. */
function amounts(rows: readonly (readonly (Cell | undefined)[])[]): number[][] {
  const { decimal } = columnDecimal(
    rows.flatMap((r) => r.flatMap((c) => (c?.v === null || c === undefined ? [] : [typeof c.v === "number" ? c.v : String(c.v)]))),
  );
  return rows.map((r) =>
    r.map((c) => (typeof c?.v === "number" ? c.v : typeof c?.v === "string" ? (parseNumber(c.v, decimal)?.value ?? 0) : 0)),
  );
}

const near = (a: number, b: number, terms: number) => Math.abs(a - b) <= 0.01 * terms + 1e-9 * Math.abs(a);

/** The first index after `start` where the rows from `start + 1` add up to row `start` in every column. */
function childrenEnd(rs: readonly (readonly number[])[], start: number, positive: boolean): number | undefined {
  const p = rs[start] ?? [];
  const sum = p.map(() => 0);
  for (let k = 1; start + k < rs.length && k <= MAX_CHILDREN; k++) {
    rs[start + k]?.forEach((v, j) => {
      sum[j] = (sum[j] ?? 0) + v;
    });
    if (sum.every((s, j) => near(s, p[j] ?? 0, k))) return start + k + 1;
    // With no negative numbers a sum only grows: once past the parent, it is over.
    if (positive && sum.some((s, j) => s > (p[j] ?? 0) && !near(s, p[j] ?? 0, k))) return undefined;
  }
  return undefined;
}
const noNegatives = (rs: readonly (readonly number[])[]): boolean => rs.every((r) => r.every((v) => v >= 0));
const MAX_CHILDREN = 500;

/**
 * Parent rows above their children. Returns each row's parent index (-1 for a parent), or undefined unless every parent
 * equals the sum of the rows after it in every column, every row is covered, and there are two or more real groups.
 */
function parents(rs: readonly (readonly number[])[]): number[] | undefined {
  const out: number[] = [];
  let groups = 0;
  const positive = noNegatives(rs);
  for (let i = 0; i < rs.length; ) {
    const end = childrenEnd(rs, i, positive);
    if (end === undefined) return undefined;
    if (end - i > 2) groups++;
    out.push(-1, ...Array.from({ length: end - i - 1 }, () => i));
    i = end;
  }
  return groups >= 2 ? out : undefined;
}

/** Every row is followed by one with the same figures: parents with a single child each. */
const inPairs = (rs: readonly (readonly number[])[]): boolean =>
  rs.length >= 4 && rs.length % 2 === 0 && rs.every((r, i) => i % 2 === 1 || r.every((v, j) => v === rs[i + 1]?.[j]));

/**
 * Some row is the sum of the two or more rows under it, or the rows come in equal pairs: subtotals that could not be
 * told apart from detail. A row with the same figure every month is skipped, since flat fees add up by chance.
 */
function hasSubtotals(rs: readonly (readonly number[])[]): boolean {
  if (inPairs(rs) && rs.some((r) => r.some((v) => v !== r[0]))) return true;
  const positive = noNegatives(rs);
  return rs.some((p, i) => p.some((v) => v !== p[0]) && (childrenEnd(rs, i, positive) ?? 0) - i > 2);
}

export function pivot(input: PivotInput): { pivot?: Pivot; checks: TableCheck[] } {
  const periods = periodColumns(input.headers);
  if (periods.length < MIN_PERIODS) return { checks: [] };
  const year = sharedYear(input, periods);
  const keys = periods.map((p) => JSON.stringify([p.year ?? year, p.month, p.quarter]));
  if (new Set(keys).size < keys.length) return { checks: [{ kind: "repeated_period", severity: "medium" }] };

  const detail = input.rows.filter((r) => !r.is_total);
  const isText = (c: number) => {
    const filled = detail.map((r) => r.cells[c]).filter((x) => x && x.v !== null && String(x.v).trim() !== "");
    return filled.length > 0 && filled.every((x) => x?.t === "s");
  };
  const first = periods[0]?.column ?? 0;
  const labels = input.names.map((_, c) => c).filter((c) => c < first && isText(c));
  const numbers = periods.every((p) => detail.every((r) => r.cells[p.column]?.t !== "d" && r.cells[p.column]?.t !== "b"));
  if (!labels.length || !numbers) return { checks: [] };

  const isPeriod = new Set(periods.map((p) => p.column));
  const checks: TableCheck[] = input.names.flatMap((name, c): TableCheck[] =>
    isPeriod.has(c) || labels.includes(c)
      ? []
      : [{ kind: "column_left_out", column: name, severity: totalLabel(name) === "no" ? "medium" : "low" }],
  );
  const values = amounts(detail.map((r) => periods.map((p) => r.cells[p.column])));
  const nested = labels.length === 1 ? parents(values) : undefined;
  if (!nested && labels.length === 1 && hasSubtotals(values)) checks.push({ kind: "possible_subtotals", severity: "high" });

  const label = labels[0] ?? 0;
  const [outer, inner] = (input.names[label] ?? "").split(/\s*[/,]\s*/);
  const names = nested ? [outer || "group", inner || "item"] : labels.map((c) => input.names[c] ?? "metric");
  const at = new Map(detail.map((r, i) => [r, i]));
  // Period columns become one row each; every other column stays as total rows, kept for cross-checks only.
  const others = input.names.map((_, c) => c).filter((c) => !labels.includes(c) && !isPeriod.has(c));
  const byColumn = new Map(periods.map((p) => [p.column, periodCell(p, year)]));
  const order = [...isPeriod, ...others].sort((a, b) => a - b);

  const rows: TableRow[] = input.rows.flatMap((r) => {
    const i = at.get(r);
    const parent = nested && i !== undefined ? nested[i] : undefined;
    const isParent = parent === -1;
    // A child row's group is the label of its parent row; its own label is the item.
    const labelOf = (x: { row: number; cells: readonly (Cell | undefined)[] }, c: number) =>
      [x.cells[c] ?? EMPTY, input.ref(x.row, c)] as const;
    const group = parent !== undefined && parent >= 0 ? detail[parent] : undefined;
    const source = !nested
      ? labels.map((c) => labelOf(r, c))
      : group
        ? [labelOf(group, label), labelOf(r, label)]
        : [labelOf(r, label), [EMPTY, input.ref(r.row, label)] as const];
    return order.map((c) => ({
      row: r.row,
      cells: [...source.map(([cell]) => cell), byColumn.get(c) ?? input.headers[c]?.at(-1) ?? EMPTY, r.cells[c] ?? EMPTY],
      is_total: r.is_total || isParent || !isPeriod.has(c),
      ...(isParent ? { is_parent: true } : {}),
      refs: [...source.map(([, ref]) => ref), input.headerRef(c), input.ref(r.row, c)],
    }));
  });
  return {
    pivot: { columns: [...names, "period", "value"].map((name) => ({ name, letter: "" })), rows },
    checks,
  };
}
