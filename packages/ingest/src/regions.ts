// Table-region detection (docs/specs/ingestion-and-profiling.md §3). Real sheets hold titles, notes,
// several tables, spacer rows, merged headers and totals; this turns a cell grid into clean tables.
import { addr, colLetter, rangeA1 } from "./a1.ts";
import { MAX_CELLS_PER_SHEET } from "./limits.ts";
import { periodLabel } from "./months.ts";
import { splitJoined, unnest } from "./nested.ts";
import { parseNumber } from "./numbers.ts";
import { pivot } from "./pivot.ts";
import { isDate, rowTotal, totalFlags, totalLabel } from "./totals.ts";
import type { Cell, TableCheck, TableColumn, TableRow } from "./types.ts";

export interface Grid {
  readonly sheet?: string;
  readonly hidden: boolean;
  /** Sheet coordinates of cells[0][0] (0-based). */
  readonly r0: number;
  readonly c0: number;
  readonly cells: (Cell | undefined)[][];
  /** Merged ranges in sheet coordinates (0-based, inclusive). */
  readonly merges: readonly { s: { r: number; c: number }; e: { r: number; c: number } }[];
  /** Outline level (Excel's row grouping) per sheet row (0-based), for the rows that have one. */
  readonly levels?: ReadonlyMap<number, number>;
}

export interface DetectedTable {
  readonly sheet?: string;
  readonly hidden_sheet: boolean;
  readonly range: string;
  readonly header_rows: number[];
  readonly columns: TableColumn[];
  readonly rows: TableRow[];
  readonly transposed: boolean;
  readonly notes: string[];
  readonly checks?: TableCheck[];
}

export interface DetectOptions {
  /** CSV/TSV: the first non-empty row is the header (no merges or titles to reason about). */
  readonly headerFirstRow?: boolean;
}

interface Box {
  r0: number;
  r1: number;
  c0: number;
  c1: number;
}

interface Layout {
  readonly box: Box;
  readonly topNotes: number[];
  readonly headerRows: number[];
  readonly dataRows: number[];
  readonly bottomNotes: number[];
  readonly cols: number[];
}

const MIN_DATA_ROWS = 3;
const MIN_COLS = 2;
const MIN_TYPE_SHARE = 0.8;

/** Cells filled from merged ranges in one sheet: Excel's own ranges never overlap, so a real sheet stays far below. */
const MAX_MERGED_CELLS = MAX_CELLS_PER_SHEET;

/** Grid with merged ranges unmerged: every cell of a merge carries the top-left value (spec §3.3). */
class View {
  readonly cells: (Cell | undefined)[][];
  /** Per row, the column spans [from, to] inside a horizontal merge. */
  private readonly across = new Map<number, [number, number][]>();
  constructor(readonly grid: Grid) {
    this.cells = grid.cells.map((row) => [...row]);
    // A merge is as large as the file says; only the part over the used range is walked.
    const lastRow = this.nRows - 1;
    const lastCol = this.nCols - 1;
    let budget = MAX_MERGED_CELLS;
    for (const m of grid.merges) {
      const top = grid.cells[m.s.r - grid.r0]?.[m.s.c - grid.c0];
      const [r0, r1] = [Math.max(0, m.s.r - grid.r0), Math.min(lastRow, m.e.r - grid.r0)];
      const [c0, c1] = [Math.max(0, m.s.c - grid.c0), Math.min(lastCol, m.e.c - grid.c0)];
      if (r1 < r0 || c1 < c0) continue;
      budget -= (r1 - r0 + 1) * (c1 - c0 + 1);
      if (budget < 0) break;
      for (let r = r0; r <= r1; r++) {
        if (top) this.cells[r]?.fill(top, c0, c1 + 1);
        if (m.e.c === m.s.c) continue;
        const spans = this.across.get(r);
        if (spans) spans.push([c0, c1]);
        else this.across.set(r, [[c0, c1]]);
      }
    }
  }
  /** Whether a horizontal merge touches these columns of the row. */
  mergedIn(r: number, c0: number, c1: number): boolean {
    return (this.across.get(r) ?? []).some(([a, b]) => a <= c1 && b >= c0);
  }
  /** The last column the row has a cell in: rows of a delimited file differ in length. */
  lastCol(r: number): number {
    return (this.cells[r]?.length ?? 0) - 1;
  }
  get nRows(): number {
    return this.cells.length;
  }
  get nCols(): number {
    // A loop, not Math.max(...rows): spreading ~150k rows overflows the call stack.
    return this.cells.reduce((m, r) => Math.max(m, r.length), 0);
  }
  cell(r: number, c: number): Cell | undefined {
    return this.cells[r]?.[c];
  }
  occupied(r: number, c: number): boolean {
    const v = this.cells[r]?.[c]?.v;
    return v !== null && v !== undefined && !(typeof v === "string" && v.trim() === "");
  }
}

/** Whether some region has a header row and too few data rows under it to count as a table. */
export function hasShortTable(grid: Grid, options: DetectOptions = {}): boolean {
  const view = new View(grid);
  return components(view).some((box) => {
    const b = trim(view, box);
    const l = b ? analyze(view, b, options) : undefined;
    return !!l && l.headerRows.length > 0 && l.cols.length >= MIN_COLS && l.dataRows.length < MIN_DATA_ROWS;
  });
}

export function detectTables(grid: Grid, options: DetectOptions = {}): DetectedTable[] {
  const view = new View(grid);
  const out: DetectedTable[] = [];
  const room = roomFor(view);
  for (const box of components(view)) {
    for (const part of split(view, box, options, room)) {
      const layout = analyze(view, part, options);
      if (layout && qualifies(view, layout)) out.push(build(view, layout));
    }
  }
  return out.sort((a, b) => rowOf(a.range) - rowOf(b.range) || colOf(a.range).localeCompare(colOf(b.range)));
}

/** Connected regions of occupied cells; a gap of one empty row or column still connects (spec §3.1). */
function components(view: View): Box[] {
  const seen = new Set<number>();
  const W = view.nCols;
  const boxes: Box[] = [];
  for (let r = 0; r < view.nRows; r++) {
    for (let c = 0; c <= view.lastCol(r); c++) {
      if (!view.occupied(r, c) || seen.has(r * W + c)) continue;
      const box: Box = { r0: r, r1: r, c0: c, c1: c };
      const stack = [[r, c] as const];
      seen.add(r * W + c);
      while (stack.length) {
        const [cr, cc] = stack.pop() ?? [0, 0];
        box.r0 = Math.min(box.r0, cr);
        box.r1 = Math.max(box.r1, cr);
        box.c0 = Math.min(box.c0, cc);
        box.c1 = Math.max(box.c1, cc);
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const nr = cr + dr;
            const nc = cc + dc;
            if (nr < 0 || nc < 0 || nc >= W || seen.has(nr * W + nc) || !view.occupied(nr, nc)) continue;
            seen.add(nr * W + nc);
            stack.push([nr, nc]);
          }
        }
      }
      boxes.push(box);
    }
  }
  return boxes;
}

function trim(view: View, b: Box): Box | undefined {
  let { r0, r1, c0, c1 } = b;
  const rowEmpty = (r: number) => cols(c0, Math.min(c1, view.lastCol(r))).every((c) => !view.occupied(r, c));
  const colEmpty = (c: number) => rows(r0, r1).every((r) => !view.occupied(r, c));
  while (r0 <= r1 && rowEmpty(r0)) r0++;
  while (r1 >= r0 && rowEmpty(r1)) r1--;
  while (c0 <= c1 && colEmpty(c0)) c0++;
  while (c1 >= c0 && colEmpty(c1)) c1--;
  return r0 <= r1 && c0 <= c1 ? { r0, r1, c0, c1 } : undefined;
}

/**
 * The one-cell gap tolerance joins side-by-side or stacked tables separated by a single blank column/row.
 * Split there when both sides are tables on their own and the far side starts a new table: a label/date
 * column or repeated header names to the right, or its own header row below. A blank spacer column or row
 * inside one table fails those tests and stays joined.
 */
function split(view: View, box: Box, options: DetectOptions, room: Room): Box[] {
  const b = trim(view, box);
  if (!b) return [];
  const table = (x: Box) => {
    room.cells -= (x.r1 - x.r0 + 1) * (x.c1 - x.c0 + 1);
    const layout = analyze(view, x, options);
    return layout && qualifies(view, layout) ? layout : undefined;
  };
  for (let c = b.c0 + 1; c < b.c1 && room.cells > 0; c++) {
    if (someRow(b, (r) => view.occupied(r, c))) continue;
    const left = trim(view, { ...b, c1: c - 1 });
    const right = trim(view, { ...b, c0: c + 1 });
    if (!left || !right) continue;
    const L = table(left);
    const R = L && table(right);
    if (L && R && startsNewTable(view, L, R)) return [...split(view, left, options, room), ...split(view, right, options, room)];
  }
  for (let r = b.r0 + 1; r < b.r1 && room.cells > 0; r++) {
    if (occupiedCount(view, r, b) || !headerBelow(view, r, b, options)) continue;
    const top = trim(view, { ...b, r1: r - 1 });
    const bottom = trim(view, { ...b, r0: r + 1 });
    if (top && bottom && table(top) && table(bottom)?.headerRows.length)
      return [...split(view, top, options, room), ...split(view, bottom, options, room)];
  }
  return [b];
}

/**
 * What looking for separate tables may still cost, in cells read. Each try reads both sides whole, so a file made of
 * blank rows and headers would be read thousands of times; past the limit the rest of a region stays one table.
 */
interface Room {
  cells: number;
}
const roomFor = (view: View): Room => ({ cells: Math.max(4_000_000, 6 * view.nRows * view.nCols) });

const someRow = (b: Box, test: (r: number) => boolean): boolean => {
  for (let r = b.r0; r <= b.r1; r++) if (test(r)) return true;
  return false;
};

/** Titles, header rows and the first data rows of a table fit in this many rows. */
const HEAD_ROWS = 30;

/** Whether a header follows this blank row, below any titles: a cheap look before both sides are read whole. */
function headerBelow(view: View, r: number, b: Box, options: DetectOptions): boolean {
  const head = trim(view, { ...b, r0: r + 1, r1: Math.min(b.r1, r + HEAD_ROWS) });
  const row = head && analyze(view, head, options)?.headerRows[0];
  if (row === undefined) return false;
  // A delimited file has no styles to go by, and its first row always counts as a header.
  return !options.headerFirstRow || namesRow(view, row, b);
}

/**
 * Whether a row of a delimited file reads as names with data under it: text cells, or a text cell and then years, dates
 * or periods the next row doesn't have. "Latte,4,4" is data, and so is any row with a blank one after it.
 */
function namesRow(view: View, r: number, b: Box): boolean {
  const filled = (row: number) => cols(b.c0, Math.min(b.c1, view.lastCol(row))).filter((c) => view.occupied(row, c));
  const isText = (c: number) => kindOf(view.cell(r, c)) === "s" && !isPeriod(r, c);
  const isPeriod = (row: number, c: number) => {
    const text = String(view.cell(row, c)?.v ?? "").trim();
    return isDate(view.cell(row, c)) || /^(?:19|20)\d\d$/.test(text) || periodLabel(text) !== undefined;
  };
  const [first, ...rest] = filled(r);
  if (first === undefined || !rest.length || !isText(first) || !filled(r + 1).length) return false;
  return rest.every((c) => isText(c) || (isPeriod(r, c) && !isPeriod(r + 1, c)));
}

function startsNewTable(view: View, left: Layout, right: Layout): boolean {
  const first = right.cols[0] ?? right.box.c0;
  const firstValues = right.dataRows.map((r) => view.cell(r, first)).filter((x) => x && x.v !== null);
  const labelColumn = firstValues.length > 0 && firstValues.filter((x) => x?.t === "s" || x?.t === "d").length / firstValues.length >= 0.8;
  const names = (l: Layout) => new Set(l.cols.map((c) => headerName(view, l.headerRows, c)).filter(Boolean));
  const leftNames = names(left);
  const repeated = [...names(right)].some((n) => leftNames.has(n));
  return labelColumn || repeated;
}

function isString(cell: Cell | undefined): boolean {
  return cell?.t === "s" && typeof cell.v === "string" && cell.v.trim() !== "";
}

function occupiedCount(view: View, r: number, b: Box): number {
  return cols(b.c0, Math.min(b.c1, view.lastCol(r))).filter((c) => view.occupied(r, c)).length;
}

function stringy(view: View, r: number, b: Box): boolean {
  const occ = occupiedCount(view, r, b);
  // Three or more date cells over a row with none are month headers, not data.
  const dates = (row: number) => cols(b.c0, b.c1).filter((c) => view.cell(row, c)?.t === "d").length;
  const months = dates(r) >= 3 && dates(r + 1) === 0 ? dates(r) : 0;
  // A year over month names ("2026" over "Jan | Feb | Mar") is a header too, though Excel stores it as a number.
  const isYear = (c: number) => /^(?:19|20)\d\d$/.test(String(view.cell(r, c)?.v ?? ""));
  const overMonths = cols(b.c0, b.c1).filter((c) => periodLabel(String(view.cell(r + 1, c)?.v ?? ""))).length >= 3;
  const years = overMonths ? cols(b.c0, b.c1).filter((c) => view.cell(r, c)?.t === "n" && isYear(c)).length : 0;
  const strings = cols(b.c0, b.c1).filter((c) => isString(view.cell(r, c))).length + months + years;
  return strings >= 2 && strings / occ >= 0.6;
}

const MAX_STACKED = 3;
const MAX_HEADER_ROWS = 8;

/** Whether every cell of the row but the first is the cell above it, merged down over both. */
function sameHeader(view: View, prev: number, next: number, b: Box): boolean {
  const others = cols(b.c0 + 1, b.c1).filter((c) => view.occupied(prev, c) || view.occupied(next, c));
  return others.length > 0 && isString(view.cell(next, b.c0)) && others.every((c) => view.cell(prev, c) === view.cell(next, c));
}

function analyze(view: View, b: Box, options: DetectOptions): Layout | undefined {
  const all = rows(b.r0, b.r1).filter((r) => occupiedCount(view, r, b) > 0);
  const width = b.c1 - b.c0 + 1;
  if (width < MIN_COLS) return undefined;
  const skip = titleRows(view, b, all, options);
  const topNotes = all.slice(0, skip);
  const i = skip;
  const body = all.slice(i);
  if (!body.length) return undefined;

  const headerRows: number[] = [];
  const h = body[0] ?? 0;
  if (options.headerFirstRow || stringy(view, h, b)) {
    headerRows.push(h);
    // Stacked header rows under a row with merged parents or gaps ("Sales" over "Revenue | Orders").
    for (let k = 1; k < MAX_HEADER_ROWS && k < body.length - 1; k++) {
      const prev = body[k - 1] ?? 0;
      const next = body[k] ?? 0;
      // A grouped report names its groups under each other ("Customer", "Document", "Product") while every other header
      // cell is merged over those rows: the merged cells say the header goes on.
      if (next === prev + 1 && !options.headerFirstRow && sameHeader(view, prev, next, b)) {
        headerRows.push(next);
        continue;
      }
      if (k >= MAX_STACKED) break;
      if (next !== prev + 1 || options.headerFirstRow || !stringy(view, next, b)) break;
      const parentMerged = view.mergedIn(prev, b.c0, b.c1);
      const parentGaps = cols(b.c0, b.c1).some((c) => !view.occupied(prev, c) && view.occupied(next, c));
      const restAllStringy = body.slice(k + 1).every((r) => stringy(view, r, b));
      if (!(parentMerged || parentGaps) || restAllStringy) break;
      headerRows.push(next);
    }
  }
  let dataRows = body.slice(headerRows.length);
  const bottomNotes: number[] = [];
  // Notes under the table: trailing single-cell text rows in the first column ("Source: …").
  while (width >= 3 && dataRows.length) {
    const last = dataRows[dataRows.length - 1] ?? 0;
    const only = cols(b.c0, b.c1).filter((c) => view.occupied(last, c));
    if (only.length === 1 && only[0] === b.c0 && isString(view.cell(last, b.c0)) && totalLabel(String(view.cell(last, b.c0)?.v)) === "no") {
      bottomNotes.unshift(last);
      dataRows = dataRows.slice(0, -1);
    } else break;
  }
  const columns = cols(b.c0, b.c1).filter((c) => [...headerRows, ...dataRows].some((r) => view.occupied(r, c)));
  return { box: b, topNotes, headerRows, dataRows, bottomNotes, cols: columns };
}

/**
 * How many leading rows are titles and notes (spec §3): single-cell rows, and in a wide sheet rows with two filled
 * cells ("Parameters: | Period: …") above the header. A delimited file has no merges, so only a lone first cell above a
 * row of names is a title there.
 */
function titleRows(view: View, b: Box, all: readonly number[], options: DetectOptions): number {
  const count = (r: number) => occupiedCount(view, r, b);
  let n = 0;
  if (options.headerFirstRow) {
    while (n < all.length && count(all[n] ?? 0) === 1 && view.occupied(all[n] ?? 0, b.c0)) n++;
    return n && stringy(view, all[n] ?? 0, b) ? n : 0;
  }
  const merged = (r: number) => view.mergedIn(r, b.c0, b.c1);
  const title = (r: number, i: number) =>
    count(r) === 1 || (count(r) === 2 && !merged(r) && all.slice(i + 1, i + 6).some((x) => count(x) >= 5 && stringy(view, x, b)));
  while (n < all.length && title(all[n] ?? 0, n)) n++;
  return n;
}

/** A cell's type, an amount written as text ("1.200", "980,50") counted with the numbers it stands among. */
const kindOf = (c: Cell | undefined): string =>
  c?.t === "s" && (parseNumber(String(c.v), ".") ?? parseNumber(String(c.v), ",")) ? "n" : (c?.t ?? "z");

/**
 * Spec §3.2: ≥ 2 columns, ≥ 3 data rows, and type consistency below the header — at least two columns whose
 * filled cells share one type (≥ 80%, total rows excluded). Free-form text blocks and scattered notes fail this.
 */
function qualifies(view: View, l: Layout): boolean {
  if (l.dataRows.length < MIN_DATA_ROWS) return false;
  const detail = l.dataRows.filter((r) => !["yes", "likely"].includes(rowTotal(l.cols.map((c) => view.cell(r, c))).verdict));
  const consistent = l.cols.filter((c) => {
    const types = detail.filter((r) => view.occupied(r, c)).map((r) => kindOf(view.cell(r, c)));
    if (!types.length) return false;
    const counts = new Map<string, number>();
    for (const t of types) counts.set(t, (counts.get(t) ?? 0) + 1);
    return Math.max(...counts.values()) / types.length >= MIN_TYPE_SHARE;
  });
  return consistent.length >= MIN_COLS;
}

function headerName(view: View, headerRows: readonly number[], c: number): string {
  const parts: string[] = [];
  for (const r of headerRows) {
    const v = view.cell(r, c)?.v;
    const s = v === null || v === undefined ? "" : String(v).trim().replace(/\s+/g, " ");
    if (s && parts[parts.length - 1] !== s) parts.push(s);
  }
  return parts.join(" / ");
}

function build(view: View, l: Layout): DetectedTable {
  const { box, headerRows, dataRows } = l;
  const notes = [...l.topNotes, ...l.bottomNotes].map((r) => {
    // "Parameters:" with "Period: January" two columns on is one note; a merged title is one cell seen many times.
    const cells = new Set(cols(box.c0, box.c1).flatMap((c) => (view.occupied(r, c) ? [view.cell(r, c)] : [])));
    return [...cells].map((c) => String(c?.v ?? "").trim()).join(" ");
  });
  const names = dedupe(l.cols.map((c) => headerName(view, headerRows, c) || `column_${colLetter(c + view.grid.c0)}`));
  const sheetRow = (r: number) => r + view.grid.r0 + 1;
  const ref = (r: number, c: number) => addr(r + view.grid.r0, c + view.grid.c0);
  const empty: Cell = { v: null, t: "z" };
  const firstRow = headerRows[0] ?? dataRows[0] ?? box.r0;
  const lastRow = dataRows[dataRows.length - 1] ?? box.r1;
  const cFirst = l.cols[0] ?? box.c0;
  const cLast = l.cols[l.cols.length - 1] ?? box.c1;
  const range = rangeA1(firstRow + view.grid.r0, cFirst + view.grid.c0, lastRow + view.grid.r0, cLast + view.grid.c0);
  const cells = dataRows.map((r) => l.cols.map((c) => view.cell(r, c)));
  const totals = totalFlags(cells, names);
  const plain = dataRows.map((r, i) => ({
    row: sheetRow(r),
    cells: (cells[i] ?? []).map((c) => c ?? empty),
    is_total: totals[i] ?? false,
  }));
  const base = {
    ...(view.grid.sheet !== undefined ? { sheet: view.grid.sheet } : {}),
    hidden_sheet: view.grid.hidden,
    range,
    header_rows: headerRows.map(sheetRow),
    notes,
  };

  // Periods across the header → long format (spec §3.5).
  const long = headerRows.length
    ? pivot({
        headers: l.cols.map((c) => headerRows.map((r) => view.cell(r, c))),
        names: l.cols.map((c) => headerName(view, headerRows, c)),
        rows: plain,
        notes: view.grid.sheet ? [...notes, view.grid.sheet] : notes,
        ref: (row, column) => addr(row - 1, (l.cols[column] ?? 0) + view.grid.c0),
        headerRef: (column) => ref(headerRows.at(-1) ?? 0, l.cols[column] ?? 0),
      })
    : { checks: [] };
  const checks = long.checks.length ? { checks: long.checks } : {};
  if (long.pivot) return { ...base, ...checks, ...long.pivot, transposed: true };

  const columns = l.cols.map((c, i) => ({ name: names[i] ?? "", letter: colLetter(c + view.grid.c0) }));
  const headers = l.cols.map((c) => [
    ...new Set(headerRows.flatMap((r) => (view.occupied(r, c) ? [String(view.cell(r, c)?.v).trim().replace(/\s+/g, " ")] : []))),
  ]);
  // Groups under each other in one column, then several names in one cell (§3.6).
  const groups = unnest({ columns, headers, rows: plain, levelOf: (row) => view.grid.levels?.get(row - 1) ?? 0 });
  const lines = groups && "rows" in groups ? groups : { columns, rows: plain };
  const flat = splitJoined(lines.columns, lines.rows) ?? lines;
  const unique = dedupe(flat.columns.map((c) => c.name));
  return {
    ...base,
    ...(groups && "check" in groups ? { checks: [...long.checks, groups.check] } : checks),
    columns: flat.columns.map((c, i) => ({ ...c, name: unique[i] ?? c.name })),
    rows: flat.rows,
    transposed: false,
  };
}

function dedupe(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((n) => {
    const k = seen.get(n) ?? 0;
    seen.set(n, k + 1);
    return k ? `${n} (${k + 1})` : n;
  });
}

function rows(a: number, b: number): number[] {
  return Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);
}
const cols = rows;

function rowOf(range: string): number {
  return Number(/\d+/.exec(range)?.[0] ?? 0);
}
function colOf(range: string): string {
  return /^[A-Z]+/.exec(range)?.[0]?.padStart(3, " ") ?? "";
}
