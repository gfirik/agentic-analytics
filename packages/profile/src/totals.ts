// The file's own total rows against the detail rows (ingestion spec §3.4): when they don't add up, something was
// dropped, counted twice or misread, and the owner is told with both numbers.
import type { TableRegion } from "@agentic-analytics/ingest";
import type { NormalizedColumn, NormalizedRow } from "@agentic-analytics/store";
import type { ColumnIssue } from "./normalize.ts";

/** Columns whose total row is not the sum of the rows: rates, prices, averages, balances, numbers that label. */
const NOT_ADDITIVE =
  /price|unit[ _]?cost|(?<!\p{L})per(?!\p{L})|за\s+(?:ед|шт)|rate|percent|share|avg|average|balance|year|code|\bid\b|№|%|цена|курс|средн|остат|доля|процент|код|год|narx|qoldiq|o'?rtacha|ulush|yil/iu;
const ADDITIVE_TYPES = new Set(["integer", "decimal", "currency"]);
const MAX_ISSUES = 3;

const periodKey = (r: NormalizedRow, at: number) => (at < 0 ? "" : String(r.values[at] ?? ""));

export function checkTotals(t: TableRegion, columns: readonly NormalizedColumn[], rows: readonly NormalizedRow[]): ColumnIssue[] {
  // A months-across table is compared month by month.
  const period = t.transposed ? columns.findIndex((c) => c.name === "period") : -1;
  const isDetail = rows.map((r) => !r.is_total);
  const lastDetail = rows.reduce((m, r, i) => (isDetail[i] ? Math.max(m, r.row) : m), 0);
  // Only rows under all the detail: a subtotal in the middle covers a part that can't always be told.
  const trailing = rows.filter((r, i) => r.is_total && r.row > lastDetail && !t.rows[i]?.is_parent);
  if (!lastDetail || !trailing.length) return [];
  const lastSubtotal = rows.reduce((m, r, i) => (r.is_total && r.row < lastDetail && !t.rows[i]?.is_parent ? Math.max(m, r.row) : m), 0);

  const out: ColumnIssue[] = [];
  for (const [j, col] of columns.entries()) {
    if (out.length >= MAX_ISSUES || !ADDITIVE_TYPES.has(col.type) || NOT_ADDITIVE.test(col.label)) continue;
    const all = new Map<string, { sum: number; section: number; n: number }>();
    for (const [i, r] of rows.entries()) {
      const v = r.values[j];
      if (!isDetail[i] || typeof v !== "number") continue;
      const key = periodKey(r, period);
      const s = all.get(key) ?? { sum: 0, section: 0, n: 0 };
      s.sum += v;
      if (r.row > lastSubtotal) s.section += v;
      s.n++;
      all.set(key, s);
    }
    for (const [key, s] of all) {
      const totals = trailing.filter((r) => periodKey(r, period) === key && typeof r.values[j] === "number");
      // Rounding in the file: half a unit, or a cent per row.
      const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.5, 0.005 * s.n, 1e-6 * Math.abs(b));
      // A line under the total ("with tax") may differ, as long as one trailing row does add up.
      if (!totals.length || totals.some((r) => near(r.values[j] as number, s.sum) || near(r.values[j] as number, s.section))) continue;
      const first = totals[0] as NormalizedRow;
      const total = first.values[j] as number;
      const sum = Math.round(s.sum * 100) / 100;
      out.push({
        kind: "total_mismatch",
        severity: "high",
        message: `the rows of "${col.label}" add up to ${sum} but the file's total row says ${total}`,
        column: col.name,
        letter: col.letter,
        rows: [first.row],
        details: { file_total: total, rows_sum: sum, ...(key ? { period: key } : {}) },
      });
      break;
    }
  }
  return out;
}
