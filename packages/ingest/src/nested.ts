// Grouped reports, as 1C and other accounting programs save them: the customer, the document and the product stand
// under each other in one column, and every group row repeats the sum of its rows (docs/specs/ingestion-and-profiling.md
// §3.6). This turns them into one row per lowest line with a column for each group, so nothing is counted twice.
import { columnDecimal, parseNumber } from "./numbers.ts";
import { NOT_ADDITIVE } from "./totals.ts";
import type { Cell, TableCheck, TableColumn, TableRow } from "./types.ts";

export interface NestedInput {
  readonly columns: readonly TableColumn[];
  /** The header cells above each column, top to bottom, without repeats. */
  readonly headers: readonly (readonly string[])[];
  readonly rows: readonly TableRow[];
  /** The row's outline level in the sheet (Excel's grouping), when the file has one. */
  readonly levelOf: (row: number) => number;
}

export interface Nested {
  readonly columns: TableColumn[];
  readonly rows: TableRow[];
}

/** Rows that look like groups counted beside their own rows, when they could not be told apart. */
export const POSSIBLE_SUBTOTALS = { kind: "possible_subtotals", severity: "high" } as const satisfies TableCheck;

const EMPTY: Cell = { v: null, t: "z" };
const MAX_DEPTH = 6;
const filled = (c: Cell | undefined): c is Cell => c !== undefined && c.v !== null && String(c.v).trim() !== "";

/** "Реализация товаров и услуг 00-00000012 от 05.01.2026 12:00:00": how 1C names a document. */
const DOCUMENT = /\sот\s+\d{1,2}\.\d{1,2}\.\d{4}/iu;

type Amounts = readonly (readonly (number | undefined)[])[];
const near = (a: number, b: number, terms: number): boolean => Math.abs(a - b) <= 0.01 * terms + 1e-9 * Math.abs(a);

/** Each row's numbers in the columns that add up; a text number is read in the column's own style. */
function amountsOf(rows: readonly TableRow[], columns: readonly TableColumn[], label: number): Amounts {
  const at = columns.flatMap((c, i) => {
    if (i === label || NOT_ADDITIVE.test(c.name)) return [];
    const cells = rows.map((r) => r.cells[i]).filter(filled);
    const { decimal } = columnDecimal(cells.flatMap((x) => (x.t === "s" ? [String(x.v)] : [])));
    if (cells.length * 2 <= rows.length) return [];
    const read: (number | undefined)[] = [];
    for (const r of rows) {
      const x = r.cells[i];
      const v = x?.t === "n" ? (x.v as number) : x?.t === "s" ? parseNumber(String(x.v), decimal)?.value : undefined;
      // A cell that holds something else than a number: not a column that adds up.
      if (v === undefined && filled(x)) return [];
      read.push(v);
    }
    return [read];
  });
  return rows.map((_, k) => at.map((read) => read[k]));
}

/** Depths from Excel's own grouping, kept only when some column proves them: every group equals the sum of its rows. */
function byOutline(rows: readonly TableRow[], amounts: Amounts, levelOf: (row: number) => number): number[] | undefined {
  const levels = rows.map((r) => levelOf(r.row));
  const used = [...new Set(levels)].sort((a, b) => a - b);
  if (used.length < 2 || used.length > MAX_DEPTH || levels[0] !== used[0]) return undefined;
  const depth = levels.map((l) => used.indexOf(l));
  if (depth.some((d, i) => i > 0 && d > (depth[i - 1] ?? 0) + 1)) return undefined;
  const width = amounts[0]?.length ?? 0;
  /** How many groups column `j` proves: each equals the sum of its rows. None when one does not. */
  const provenBy = (j: number): number => {
    let groups = 0;
    // Open groups, outermost first: what each says it is, and what its direct rows have added up to.
    const open: { own: number | undefined; sum: number; rows: number }[] = [];
    const close = (to: number): boolean => {
      while (open.length > to) {
        const g = open.pop();
        if (!g?.rows) continue;
        groups++;
        if (g.own === undefined || !near(g.own, g.sum, g.rows)) return false;
      }
      return true;
    };
    for (const [i, d] of depth.entries()) {
      if (!close(d)) return 0;
      const v = amounts[i]?.[j];
      const parent = open[d - 1];
      if (parent) {
        parent.sum += v ?? 0;
        parent.rows++;
      }
      open.push({ own: v, sum: 0, rows: 0 });
    }
    return close(0) ? groups : 0;
  };
  const proofs = Array.from({ length: width }, (_, j) => provenBy(j));
  // One group alone (a single warehouse) needs every column to agree.
  return proofs.some((n) => n >= 2) || (width > 0 && depth.length > 2 && proofs.every((n) => n === 1)) ? depth : undefined;
}

/**
 * Depths from the figures alone, for a file whose grouping was lost. For a report with this many levels, a row above the
 * lowest one is a group whose rows add up to it in every column; the first depth at which every row finds its place is the
 * report's. A plain list never fits any.
 */
function bySums(rows: readonly TableRow[], amounts: Amounts, printed: Amounts): number[] | undefined {
  if (!amounts[0]?.length || amounts.some((r) => r.some((v) => v === undefined))) return undefined;
  const values = amounts as readonly (readonly number[])[];
  // With nothing below zero, a sum that has passed the group's own figure never comes back to it.
  const rising = values.every((r) => r.every((v) => v >= 0));
  for (let lowest = 1; lowest < MAX_DEPTH; lowest++) {
    const depth: number[] = [];
    let real = 0;
    const end = (at: number, d: number): number | undefined => {
      const own = values[at];
      if (!own) return undefined;
      depth[at] = d;
      if (d === lowest) return at + 1;
      const sum = own.map(() => 0);
      let next = at + 1;
      for (let n = 1; next < rows.length; n++) {
        const child = values[next] ?? [];
        const after = end(next, d + 1);
        if (after === undefined) return undefined;
        for (const [j, v] of child.entries()) sum[j] = (sum[j] ?? 0) + v;
        next = after;
        if (sum.every((s, j) => near(s, own[j] ?? 0, n))) {
          if (n > 1) real++;
          return next;
        }
        if (rising && sum.some((s, j) => s - (own[j] ?? 0) > 0.01 * rows.length + 1e-9 * s)) return undefined;
      }
      return undefined;
    };
    let at: number | undefined = 0;
    while (at !== undefined && at < rows.length) at = end(at, 0);
    if (at === undefined) continue;
    if (real >= 2) return depth;
    // One group over all the other rows (a single warehouse): two columns agree, or the printed total is the group's own.
    const [top] = values;
    const whole = real === 1 && lowest === 1 && depth.every((d, i) => (d === 0) === (i === 0));
    const told = printed.some((r) => r.some((v, j) => v !== undefined && near(v, top?.[j] ?? Number.NaN, rows.length)));
    if (whole && ((top?.filter((v) => v !== 0).length ?? 0) >= 2 || told)) return depth;
  }
  return undefined;
}

/** Rows added up at most while looking: figures that rise and fall forever must not hold the server. */
const MAX_STEPS = 2_000_000;

/**
 * Whether rows of a list that stays as it is equal the sum of the rows under them, in two or more columns and more than
 * a few times: groups that could not be told apart, whose amounts would be counted twice. In a long list of small figures
 * a few rows add up by chance, so the groups must also hold a tenth of the rows.
 */
function sumsInside(amounts: Amounts): boolean {
  // The first row alone equals all the others: a group whose name nothing else confirms.
  const [top, ...others] = amounts;
  const all = (top ?? []).some((v, j) => {
    const under = others.map((r) => r[j]);
    return (
      v &&
      others.length > 2 &&
      under.every((x) => x !== undefined && x > 0) &&
      near(
        under.reduce<number>((a, x) => a + (x ?? 0), 0),
        v,
        others.length,
      )
    );
  });
  if (all) return true;
  if ((amounts[0]?.length ?? 0) < 2) return false;
  let found = 0;
  let held = 0;
  /** The first row no group found so far holds: rows are not held twice. */
  let free = 0;
  const enough = () => found >= 3 && held * 10 >= amounts.length;
  let steps = 0;
  for (const [i, own] of amounts.entries()) {
    if (own.some((v) => v === undefined || v <= 0)) continue;
    const sum = own.map(() => 0);
    for (let k = i + 1; k < amounts.length; k++) {
      if (++steps > MAX_STEPS) return enough();
      for (const [j, v] of (amounts[k] ?? []).entries()) sum[j] = (sum[j] ?? 0) + (v ?? 0);
      if (k > i + 1 && sum.every((s, j) => near(s, own[j] ?? 0, k - i))) {
        found++;
        held += Math.max(0, k + 1 - Math.max(i, free));
        free = Math.max(free, k + 1);
      }
      if (sum.some((s, j) => s >= (own[j] ?? 0))) break;
    }
  }
  return enough();
}

/** Depths from heading rows: a name alone on its row, with its lines and their figures under it, more than once. */
function byHeadings(rows: readonly TableRow[], label: number): number[] | undefined {
  const alone = rows.map((r) => filled(r.cells[label]) && r.cells.every((c, i) => i === label || !filled(c)));
  const heads = alone.filter(Boolean).length;
  if (heads < 2 || !alone[0] || alone.at(-1) || heads * 2 > rows.length) return undefined;
  if (alone.some((a, i) => a && alone[i + 1])) return undefined;
  return alone.map((a) => (a ? 0 : 1));
}

/** A name for each level: from the header rows ("Customer" over "Document" over "Product"), else from what it holds. */
function levelNames(headers: readonly string[], depth: readonly number[], labels: readonly string[], levels: number): string[] {
  if (headers.length === levels) return [...headers];
  const split = (headers.at(-1) ?? "").split(/\s*[/,;]\s*/).filter(Boolean);
  if (split.length === levels) return split;
  return Array.from({ length: levels }, (_, d) => {
    const own = labels.filter((_, i) => depth[i] === d);
    if (own.length && own.every((l) => DOCUMENT.test(l))) return "Документ";
    if (d === levels - 1 && headers.length) return headers.at(-1) ?? "";
    return levels === 2 ? "Group" : `Group ${d + 1}`;
  });
}

export function unnest(input: NestedInput): Nested | { readonly check: TableCheck } | undefined {
  const { columns, rows } = input;
  const at = rows.flatMap((r, i) => (r.is_total ? [] : [i]));
  const detail = at.map((i) => rows[i] as TableRow);
  const label = columns.findIndex((_, i) => detail.filter((r) => filled(r.cells[i]) && r.cells[i]?.t === "s").length * 2 > detail.length);
  // The groups stand in the first text column, and every row names itself there.
  if (label < 0 || detail.length < 3 || detail.some((r) => !filled(r.cells[label]))) return undefined;
  const amounts = amountsOf(detail, columns, label);
  const printed = amountsOf(
    rows.filter((r) => r.is_total),
    columns,
    label,
  );
  const depth = byOutline(detail, amounts, input.levelOf) ?? bySums(detail, amounts, printed) ?? byHeadings(detail, label);
  if (!depth) return sumsInside(amounts) ? { check: POSSIBLE_SUBTOTALS } : undefined;

  const levels = depth.reduce((m, d) => Math.max(m, d), 0) + 1;
  const names = levelNames(
    input.headers[label] ?? [],
    depth,
    detail.map((r) => String(r.cells[label]?.v)),
    levels,
  );
  const detailAt = new Map(at.map((i, k) => [i, k]));
  const open: Cell[] = [];
  const out = rows.map((r, i): TableRow => {
    const k = detailAt.get(i);
    const rest = r.cells.filter((_, c) => c !== label);
    const own = r.cells[label] ?? EMPTY;
    if (k === undefined) return { ...r, cells: [own, ...Array.from({ length: levels - 1 }, () => EMPTY), ...rest] };
    const d = depth[k] ?? 0;
    open.length = d;
    open[d] = own;
    const group = (depth[k + 1] ?? 0) > d;
    return {
      ...r,
      cells: [...Array.from({ length: levels }, (_, x) => open[x] ?? EMPTY), ...rest],
      is_total: group,
      ...(group ? { is_parent: true } : {}),
    };
  });
  const letter = columns[label]?.letter ?? "";
  return { columns: [...names.map((name) => ({ name, letter })), ...columns.filter((_, c) => c !== label)], rows: out };
}

/**
 * How one cell joins several names: "Notebook; Main warehouse" in 1C's universal report, a line each in its account card.
 */
const JOINED = /[;\n]/;

/**
 * Splits a text column in which every cell holds the same number of parts joined with ";" or line breaks into one column a part, named by
 * the header's own parts when it has as many. A person's note with a stray ";" has no fixed number of parts.
 */
export function splitJoined(columns: readonly TableColumn[], rows: readonly TableRow[]): Nested | undefined {
  const parts = columns.map((_, i) => {
    const cells = rows.filter((r) => !r.is_total && filled(r.cells[i])).map((r) => r.cells[i] as Cell);
    if (cells.length < 3 || cells.some((c) => c.t !== "s")) return 1;
    const n = String(cells[0]?.v).split(JOINED).length;
    return n > 1 && n <= MAX_DEPTH && cells.every((c) => String(c.v).split(JOINED).length === n) ? n : 1;
  });
  if (parts.every((n) => n === 1)) return undefined;
  return {
    columns: columns.flatMap((c, i) => {
      const n = parts[i] ?? 1;
      if (n === 1) return [c];
      const own = c.name
        .split(/[;,/]/)
        .map((s) => s.trim())
        .filter(Boolean);
      return Array.from({ length: n }, (_, k) => ({
        name: own.length === n ? (own[k] ?? "") : k ? `${c.name} (${k + 1})` : c.name,
        letter: c.letter,
      }));
    }),
    rows: rows.map((r) => ({
      ...r,
      cells: r.cells.flatMap((c, i) => {
        const n = parts[i] ?? 1;
        if (n === 1) return [c];
        const values = r.is_total ? [String(c.v ?? "")] : String(c.v ?? "").split(JOINED);
        return Array.from({ length: n }, (_, k) => (values[k]?.trim() ? { v: values[k]?.trim() ?? "", t: "s" as const } : EMPTY));
      }),
    })),
  };
}
