// Column type inference and normalization (docs/specs/ingestion-and-profiling.md §5–6): ingestion's raw
// cells become typed values (ISO dates, numbers, booleans, trimmed text) plus a `_period` at the job grain.
import {
  type Cell,
  columnDecimal,
  type DecimalSeparator,
  decimalMajority,
  detectCurrency,
  NOT_ADDITIVE,
  parseNumber,
  type TableRegion,
} from "@agentic-analytics/ingest";
import type { Grain } from "@agentic-analytics/schema";
import type { ColumnType, NormalizedColumn, NormalizedRow, NormalizedTable, NormalizedValue } from "@agentic-analytics/store";
import { dateParts, documentDate, titleMonth } from "./date-parts.ts";
import { type DateOrderDecision, dateOrderEvidence, detectDateOrder, parseDate, serialToDate } from "./dates.ts";
import { columnNames } from "./names.ts";
import { isMoneyHeader, isTotalHeader } from "./roles/money.ts";
import { checkTotals } from "./totals.ts";

export type { Grain };

export interface ColumnIssue {
  readonly kind:
    | "date_format_ambiguity"
    | "date_format_conflict"
    | "mixed_currency"
    | "unparseable_value"
    | "ambiguous_number"
    | "total_mismatch";
  readonly severity: "high" | "medium" | "low";
  readonly message: string;
  readonly column: string; // snake_case name
  readonly letter: string;
  /** Sheet rows the issue is about (capped). */
  readonly rows: readonly number[];
  readonly details?: Record<string, unknown>;
}

export interface NormalizeResult {
  readonly table: NormalizedTable;
  readonly issues: ColumnIssue[];
  /** Name of the column `_period` was derived from, if any. */
  readonly periodColumn?: string;
}

const MIN_SHARE = 0.9;
const DATE_HEADER = /date|month|period|day|time|дата|месяц|период|день|sana|oy\b|kun/i;
export const ID_HEADER = /(^|[\s_/(])(id|code|sku|№|no\.?|number|номер|код|артикул|raqam)($|[\s_/)])/i;
const NOTE_HEADER = /note|comment|description|remark|memo|details|примечание|комментарий|описание|izoh/i;
const TRUE_WORDS = new Set(["true", "yes", "y", "да", "ha", "1"]);
const FALSE_WORDS = new Set(["false", "no", "n", "нет", "yo'q", "yoq", "0"]);
/** More digits than a number holds exactly: an account or card number. */
const LONG_DIGITS = /^\d{16,}$/;

const isFilled = (c: Cell | undefined): c is Cell => c !== undefined && c.v !== null && !(typeof c.v === "string" && c.v.trim() === "");

interface Inferred {
  readonly type: ColumnType;
  readonly currency?: string;
  readonly decimal: DecimalSeparator;
  readonly dates?: DateOrderDecision;
  /** Numbers that encode a month as `year.month` (2002.10 is October 2002), as Stats NZ and Infoshare exports do. */
  readonly yearMonth?: boolean;
  readonly issues: Omit<ColumnIssue, "column" | "letter" | "rows">[];
}

/** A document number behind a short letter prefix: "C489434", "CN-1021". */
const PREFIXED_ID = /^[A-Za-z]{1,3}-?\d+$/;
/** Headers that name a count (quantity, units): a few "x2" cells in one are typos, not document numbers. */
export const COUNT_NAME =
  /qty|quantity|count|units|pcs|pieces|orders|кол|шт|количество|soni|dona|terjual|cantidad|unidades|quantid|quantit|menge|anzahl|adet|miktar/i;

/**
 * `year.month` as a number → the month's first day ("2002-10-01"), or undefined. The month is the two decimals:
 * 2002.1 is how "2002.10" reads once parsed as a number, so it is October; 2002.01 is January; 2002.13 and 2002.55
 * are not months, and years outside 1900–2100 are not periods.
 */
export function yearMonthOf(v: number): string | undefined {
  if (!Number.isFinite(v)) return undefined;
  const y = Math.floor(v);
  const hundredths = (v - y) * 100;
  const m = Math.round(hundredths);
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || Math.abs(hundredths - m) > 1e-6) return undefined;
  return `${y}-${String(m).padStart(2, "0")}-01`;
}

const textsOf = (cells: readonly (Cell | undefined)[]): string[] =>
  cells.filter(isFilled).flatMap((c) => (c.t === "s" ? [String(c.v).trim()] : []));

/** Short label-like values are categories; long or sentence-like values, or a notes-style header, are free text. */
export function categoryLike(label: string, values: readonly string[]): boolean {
  if (!values.length || NOTE_HEADER.test(label)) return false;
  const distinct = new Set(values.map((v) => v.trim().toLowerCase())).size;
  // Loops, not Math.max(...values): spreading a large column overflows the call stack.
  const avgLength = values.reduce((s, v) => s + v.length, 0) / values.length;
  const maxWords = values.reduce((m, v) => Math.max(m, v.trim().split(/\s+/).length), 0);
  return avgLength <= 40 && maxWords <= 6 && (distinct <= 50 || distinct / values.length <= 0.5);
}

/**
 * Decides a column's type from its detail (non-total) cells. `tableDecimal` is the separator the table's other columns
 * show, for a column whose own values don't say.
 */
export function inferColumn(label: string, cells: readonly (Cell | undefined)[], tableDecimal?: DecimalSeparator): Inferred {
  const filled = cells.filter(isFilled);
  const strings = textsOf(cells);
  const money = isMoneyHeader(label);
  const { decimal, doubt: twoWays } = columnDecimal(
    filled.map((c) => (c.t === "n" ? (c.v as number) : String(c.v).trim())),
    { fallback: tableDecimal, isCount: COUNT_NAME.test(label), isMoney: money && !NOT_ADDITIVE.test(label) },
  );
  const share = (n: number) => (filled.length ? n / filled.length : 0);
  if (!filled.length) return { type: "text", decimal, issues: [] };

  // Dates: typed date cells, or text dates with a per-column day/month order.
  const dates = detectDateOrder(strings);
  const parsedDates = filled.filter((c) => c.t === "d" || (c.t === "s" && parseDate(String(c.v), dates.order)));
  if (share(parsedDates.length) >= MIN_SHARE) {
    const hasTime = filled.some((c) => /[T ]\d{1,2}:\d{2}/.test(String(c.v)));
    const issues: Inferred["issues"] = [];
    if (dates.conflict) {
      issues.push({
        kind: "date_format_conflict",
        severity: "medium",
        message: `column mixes day-first and month-first dates (${dates.dmy} vs ${dates.mdy} decisive values)`,
        details: { ...dates },
      });
    } else if (dates.ambiguous > 0) {
      issues.push({
        kind: "date_format_ambiguity",
        severity: dates.assumed ? "medium" : "low",
        message: dates.assumed
          ? `${dates.ambiguous} dates could be day-first or month-first and nothing decides it; read day-first (assumption)`
          : `${dates.ambiguous} dates could be day-first or month-first; read ${dates.order === "dmy" ? "day-first" : "month-first"} because ${dates.order === "dmy" ? dates.dmy : dates.mdy} values only fit that order`,
        details: { ...dates },
      });
    }
    return { type: hasTime ? "datetime" : "date", decimal, dates, issues };
  }

  // Booleans.
  const bools = filled.filter(
    (c) =>
      c.t === "b" ||
      (c.t === "s" && (TRUE_WORDS.has(String(c.v).trim().toLowerCase()) || FALSE_WORDS.has(String(c.v).trim().toLowerCase()))),
  );
  if (share(bools.length) >= MIN_SHARE && filled.some((c) => c.t === "b" || !/^[01]$/.test(String(c.v))))
    return { type: "boolean", decimal, issues: [] };

  // Long digit strings are identifiers: as numbers they would lose digits or overflow.
  if (strings.some((v) => LONG_DIGITS.test(v)) && share(filled.filter((c) => /^\d+$/.test(String(c.v).trim())).length) >= MIN_SHARE)
    return { type: "id", decimal, issues: [] };

  // Numbers, percentages and money.
  const parsed = filled.map((c) =>
    c.t === "n"
      ? { value: c.v as number, percent: false, currency: undefined }
      : c.t === "s"
        ? parseNumber(String(c.v), decimal)
        : undefined,
  );
  const numeric = parsed.filter((p) => p !== undefined);
  if (share(numeric.length) >= MIN_SHARE) {
    const values = numeric.map((p) => p.value);
    // Excel serials in a date-named column.
    // A money header that names its period ("Выручка за месяц") is still money.
    if (DATE_HEADER.test(label) && !money && values.every((v) => Number.isInteger(v) && serialToDate(v)))
      return { type: "date", decimal, issues: [] };
    // `year.month` periods in a date-named column.
    if (DATE_HEADER.test(label) && values.every((v) => yearMonthOf(v) !== undefined))
      return { type: "date", decimal, yearMonth: true, issues: [] };
    // Whole numbers mixed with letter-prefixed numbers ("489434", "C489434") are identifiers: document numbers whose
    // prefix marks a kind of document (a cancellation, a credit note). Read as numbers, every prefixed cell would be
    // emptied as unparseable.
    const others = filled.flatMap((c, i) => (parsed[i] === undefined ? [String(c.v).trim()] : []));
    if (
      others.length &&
      others.length < values.length &&
      !COUNT_NAME.test(label) &&
      values.every((v) => Number.isInteger(v) && v >= 0) &&
      others.every((v) => PREFIXED_ID.test(v))
    )
      return { type: "id", decimal, issues: [] };
    const formatPercent = filled.some((c) => typeof c.z === "string" && c.z.includes("%"));
    if (formatPercent || numeric.some((p) => p.percent)) return { type: "percent", decimal, issues: [] };
    const doubt: Inferred["issues"] = twoWays
      ? [
          {
            kind: "ambiguous_number",
            severity: "medium",
            message: `values such as "${strings.find((v) => /[.,]/.test(v)) ?? ""}" could use the separator for thousands or for decimals and nothing in the file decides; read as thousands`,
          },
        ]
      : [];
    const currencies = new Set<string>();
    for (const p of numeric) if (p.currency) currencies.add(p.currency);
    for (const c of filled) {
      const code = typeof c.z === "string" ? detectCurrency(c.z.replace(/"[^"]*"/g, (m) => m.slice(1, -1))) : undefined;
      if (code) currencies.add(code);
    }
    if (currencies.size > 1) {
      return {
        type: "currency",
        decimal,
        issues: [mixedCurrency([...currencies].sort()), ...doubt],
      };
    }
    if (currencies.size === 1) return { type: "currency", currency: [...currencies][0] ?? "", decimal, issues: doubt };
    if (money) return { type: "currency", decimal, issues: doubt };
    return { type: values.every((v) => Number.isSafeInteger(v)) ? "integer" : "decimal", decimal, issues: doubt };
  }

  // Text: identifiers, categories, free text.
  if (ID_HEADER.test(label)) return { type: "id", decimal, issues: [] };
  const values = filled.map((c) => String(c.v));
  return { type: categoryLike(label, values) ? "category" : "text", decimal, issues: [] };
}

/** Normalizes one cell to the column's type; undefined means the cell doesn't fit the type. */
export function normalizeCell(cell: Cell | undefined, inferred: Inferred): NormalizedValue | undefined {
  if (!isFilled(cell)) return null;
  const raw = cell.v;
  switch (inferred.type) {
    case "date":
    case "datetime": {
      const iso = inferred.yearMonth
        ? yearMonthOf(cell.t === "n" ? (raw as number) : (parseNumber(String(raw), inferred.decimal)?.value ?? Number.NaN))
        : cell.t === "d"
          ? String(raw).replace("T", " ")
          : cell.t === "n"
            ? serialToDate(raw as number)?.iso
            : parseDate(String(raw), inferred.dates?.order ?? "dmy")?.iso;
      if (!iso) return undefined;
      return inferred.type === "date" ? iso.slice(0, 10) : iso.length === 10 ? `${iso} 00:00:00` : iso;
    }
    case "integer":
    case "decimal":
    case "currency":
    case "percent": {
      if (cell.t === "n") return raw as number;
      if (cell.t !== "s") return undefined;
      return parseNumber(String(raw), inferred.decimal)?.value;
    }
    case "boolean": {
      if (cell.t === "b") return raw as boolean;
      const w = String(raw).trim().toLowerCase();
      return TRUE_WORDS.has(w) ? true : FALSE_WORDS.has(w) ? false : undefined;
    }
    default:
      return typeof raw === "string" ? raw.trim() : String(raw);
  }
}

/** `_period` key for an ISO date at the job grain. */
export function periodOf(iso: string, grain: Grain): string {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  const d = Number(iso.slice(8, 10));
  switch (grain) {
    case "day":
      return iso.slice(0, 10);
    case "month":
      return iso.slice(0, 7);
    case "quarter":
      return `${y}-Q${Math.ceil(m / 3)}`;
    case "year":
      return String(y);
    case "week": {
      // ISO 8601 week: the week with the year's first Thursday is week 1.
      const date = new Date(Date.UTC(y, m - 1, d));
      const day = (date.getUTCDay() + 6) % 7;
      date.setUTCDate(date.getUTCDate() - day + 3);
      const weekYear = date.getUTCFullYear();
      const firstThursday = new Date(Date.UTC(weekYear, 0, 4));
      const week =
        1 + Math.round(((date.getTime() - firstThursday.getTime()) / 86_400_000 - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7);
      return `${weekYear}-W${String(week).padStart(2, "0")}`;
    }
  }
}

const mixedCurrency = (codes: readonly string[]): Inferred["issues"][number] => ({
  kind: "mixed_currency",
  severity: "high",
  message: `amounts are in more than one currency (${codes.join(", ")})`,
  details: { currencies: codes },
});

const CURRENCY_HEADER =
  /^\s*(?:(?:document |doc\.? )?currency(?: code)?|curr|ccy|валюта(?: документа| взаиморасчетов)?|valyuta(?:si)?)\s*$/iu;
const CODES: ReadonlySet<string> = new Set(Intl.supportedValuesOf("currency"));

/** More different values than this under "Currency" are not currencies. */
const MAX_CURRENCIES = 6;

/** The one column that names each row's currency. */
function currencyColumn(
  labels: readonly string[],
  byColumn: readonly (readonly (Cell | undefined)[])[],
): { readonly codes: readonly string[]; readonly of: (cells: readonly (Cell | undefined)[]) => string | undefined } | undefined {
  const found = labels.flatMap((l, i) => (CURRENCY_HEADER.test(l) ? [i] : []));
  const at = found[0];
  if (at === undefined || found.length > 1) return undefined;
  // A currency written in a way no list has ("у.е.") is still another one than the soums beside it: it keeps its own name.
  const code = (c: Cell | undefined): string | undefined => {
    const v = isFilled(c) ? String(c.v).trim() : "";
    const upper = v.toUpperCase();
    return CODES.has(upper) ? upper : v ? (detectCurrency(`1 ${v}`) ?? v.toLowerCase()) : undefined;
  };
  const filled = (byColumn[at] ?? []).filter(isFilled);
  const codes = [...new Set(filled.flatMap((c) => code(c) ?? []))].sort();
  const unknown = codes.filter((c) => !CODES.has(c));
  // One name nobody knows says nothing; numbers under "Currency" are exchange rates.
  if (!codes.length || (unknown.length && (codes.length === 1 || codes.length > MAX_CURRENCIES || unknown.some((c) => /\d/.test(c)))))
    return undefined;
  return { codes, of: (cells) => code(cells[at]) };
}

export function normalizeTable(t: TableRegion, grain: Grain = "month"): NormalizeResult {
  const names = columnNames(t.columns.map((c) => c.name));
  const detail = t.rows.filter((r) => !r.is_total);
  const byColumn = t.columns.map((_, i) => detail.map((r) => r.cells[i]));
  // The file's own way of writing decimals, from its number texts (dates are not numbers, and only a mark is evidence).
  const tableDecimal = decimalMajority(byColumn.flatMap((cells) => textsOf(cells).filter((v) => /[.,]/.test(v) && !parseDate(v))));
  const inferred = t.columns.map((c, i) => inferColumn(c.name, byColumn[i] ?? [], tableDecimal));
  // A "Currency" column says what the amounts beside it are in: one code, and it is theirs; several, and each row has its own.
  const stated = currencyColumn(
    t.columns.map((c) => c.name),
    byColumn,
  );
  if (stated)
    for (const [i, found] of inferred.entries()) {
      // Beside a currency, "Total" is money.
      const total = (found.type === "integer" || found.type === "decimal") && isTotalHeader(t.columns[i]?.name ?? "");
      const inf = total ? { ...found, type: "currency" as const } : found;
      if (inf.type !== "currency" || inf.currency || inf.issues.some((x) => x.kind === "mixed_currency")) continue;
      inferred[i] =
        stated.codes.length === 1
          ? { ...inf, currency: stated.codes[0] as string }
          : { ...inf, issues: [mixedCurrency(stated.codes), ...inf.issues] };
    }
  const issues: ColumnIssue[] = [];
  const columns: NormalizedColumn[] = t.columns.map((c, i) => {
    const inf = inferred[i];
    return {
      name: names[i] ?? `column_${i + 1}`,
      label: c.name,
      letter: c.letter,
      type: inf?.type ?? "text",
      ...(inf?.currency ? { currency: inf.currency } : {}),
    };
  });
  for (const [i, inf] of inferred.entries()) {
    const col = columns[i];
    if (!col) continue;
    for (const issue of inf.issues) {
      // Date issues point at the values that could be read either way; others at the first detail row.
      const ambiguousRows = detail
        .filter((r) => {
          const v = r.cells[i]?.v;
          return typeof v === "string" && dateOrderEvidence(v) === "ambiguous";
        })
        .map((r) => r.row);
      const rows = issue.kind.startsWith("date_format") && ambiguousRows.length ? ambiguousRows : detail.slice(0, 1).map((r) => r.row);
      issues.push({
        ...issue,
        column: col.name,
        letter: col.letter,
        rows: rows.slice(0, 20),
        details: { ...issue.details, affected_rows: rows.length },
      });
    }
  }

  // `_period` comes from the first date column, preferring a date-named header.
  const whole = columns.some((c) => c.type === "date" || c.type === "datetime");
  const labels = t.columns.map((c) => c.name);
  const month = whole ? undefined : titleMonth([...t.notes, t.sheet ?? ""]);
  const parts = whole
    ? undefined
    : (dateParts(labels, byColumn) ??
      documentDate(labels, byColumn) ??
      // Months or years of its own make a table a series, whatever its title says.
      (month && !labels.some((l) => DATE_HEADER.test(l)) ? { from: [], dateOf: () => month } : undefined));
  if (parts) {
    const from = parts.from.flatMap((i) => columns[i] ?? []);
    const names = new Set(columns.map((c) => c.name));
    let name = "date";
    for (let k = 2; names.has(name); k++) name = `date_${k}`;
    const label = from.length ? `Date (${from.map((c) => c.label).join(", ")})` : "Month (from the title)";
    columns.push({ name, label, letter: from[0]?.letter ?? "A", type: "date", made_from: from.map((c) => c.name) });
  }
  const dateCols = columns.map((c, i) => ({ c, i })).filter(({ c }) => c.type === "date" || c.type === "datetime");
  const periodCol = dateCols.find(({ c }) => DATE_HEADER.test(c.label)) ?? dateCols[0];

  const unparseable = new Map<number, number[]>();
  const rows: NormalizedRow[] = t.rows.map((r) => {
    const values = r.cells.map((cell, i) => {
      const inf = inferred[i];
      const v = inf ? normalizeCell(cell, inf) : null;
      // A total row's text ("Итого" under a number column) is not a bad value of that column.
      if (v === undefined && r.is_total) return null;
      if (v === undefined) {
        // Push in place: copying the list per bad cell is quadratic in the number of bad cells.
        const bad = unparseable.get(i);
        if (bad) bad.push(r.row);
        else unparseable.set(i, [r.row]);
        return null;
      }
      return v;
    });
    if (parts) values.push((r.is_total ? undefined : parts.dateOf(r.cells)) ?? null);
    const p = periodCol ? values[periodCol.i] : null;
    return { row: r.row, is_total: r.is_total, period: typeof p === "string" ? periodOf(p, grain) : null, values };
  });

  // Mixed-currency columns get a companion column with each row's currency (spec §6: flagged, never converted), and only
  // the amounts in the most common one stay in the column: any sum over it would add USD to UZS.
  const mixed = inferred.map((inf, i) => (inf.issues.some((x) => x.kind === "mixed_currency") ? i : -1)).filter((i) => i >= 0);
  const taken = new Set(columns.map((c) => c.name));
  for (const i of mixed) {
    const col = columns[i];
    if (!col) continue;
    // Identifiers are capped at 63 characters: leave room for "_currency" and a numeric suffix.
    const stem = col.name.slice(0, 50);
    let name = `${stem}_currency`;
    for (let k = 2; taken.has(name); k++) name = `${stem}_currency_${k}`;
    taken.add(name);
    columns.push({ name, label: `${col.label} (currency)`, letter: col.letter, type: "category" });
    const codes = rows.map((_, j) => {
      const cell = t.rows[j]?.cells[i];
      const own =
        cell?.t === "s"
          ? parseNumber(String(cell.v), inferred[i]?.decimal ?? ".")?.currency
          : typeof cell?.z === "string"
            ? detectCurrency(cell.z)
            : undefined;
      return own ?? stated?.of(t.rows[j]?.cells ?? []);
    });
    const count = new Map<string, number>();
    rows.forEach((r, j) => {
      const code = codes[j];
      if (code && !r.is_total && typeof r.values[i] === "number") count.set(code, (count.get(code) ?? 0) + 1);
    });
    const [main] = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? [];
    const out = new Map<string, { rows: number; total: number }>();
    rows.forEach((r, j) => {
      const [code, v] = [codes[j], r.values[i]];
      if (code && code !== main && typeof v === "number") {
        if (!r.is_total) {
          const had = out.get(code) ?? { rows: 0, total: 0 };
          out.set(code, { rows: had.rows + 1, total: had.total + v });
        }
        (r.values as NormalizedValue[])[i] = null;
      }
      (r.values as NormalizedValue[]).push(code ?? null);
    });
    if (main) {
      columns[i] = { ...col, ...(CODES.has(main) ? { currency: main } : {}) };
      const issue = issues.find((x) => x.kind === "mixed_currency" && x.column === col.name);
      if (issue)
        Object.assign(issue, {
          message: `"${col.label}" has amounts in more than one currency. Only those in ${main} are counted; left out: ${[...out].map(([c, o]) => `${o.rows} ${o.rows === 1 ? "row" : "rows"} in ${c}, ${Math.round(o.total * 100) / 100} in all`).join("; ")}. Nothing is converted`,
          details: { ...issue.details, counted: main, left_out: Object.fromEntries(out) },
        });
    }
  }
  for (const [i, bad] of unparseable) {
    const col = columns[i];
    if (!col) continue;
    issues.push({
      kind: "unparseable_value",
      severity: "low",
      message: `${bad.length} value(s) in "${col.label}" don't fit its ${col.type} type and were left empty`,
      column: col.name,
      letter: col.letter,
      rows: bad.slice(0, 20),
    });
  }

  issues.push(...checkTotals(t, columns, rows));

  return {
    table: {
      id: t.id,
      file_id: t.file_id,
      ...(t.sheet !== undefined ? { sheet: t.sheet } : {}),
      range: t.range,
      hidden_sheet: t.hidden_sheet,
      header_rows: t.header_rows,
      notes: t.notes,
      transposed: t.transposed,
      columns,
      rows,
    },
    issues,
    ...(periodCol ? { periodColumn: periodCol.c.name } : {}),
  };
}
