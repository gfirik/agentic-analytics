// Shapes met in public files of real businesses (a batik shop in Indonesia, a Greek dairy): headers in other languages, a
// date written across columns, and sales counted in units.
import { type Cell, ingest, monthNumber, type TableRegion } from "@agentic-analytics/ingest";
import { Workspace } from "@agentic-analytics/store";
import { describe, expect, it } from "vitest";
import { profileJob } from "../src/index.ts";
import { normalizeTable } from "../src/normalize.ts";
import { isMoneyHeader } from "../src/roles/money.ts";
import { columnCandidates, type RoleColumn } from "../src/roles/score.ts";

const cell = (v: string | number): Cell => ({ v, t: typeof v === "number" ? "n" : "s" });
const table = (header: string[], ...rows: (string | number)[][]): TableRegion => ({
  id: "T1",
  file_id: "F1",
  range: "A1",
  hidden_sheet: false,
  header_rows: [1],
  notes: [],
  transposed: false,
  columns: header.map((name, i) => ({ name, letter: String.fromCharCode(65 + i) })),
  rows: rows.map((r, i) => ({ row: i + 2, is_total: false, cells: r.map(cell) })),
});
const periods = (t: TableRegion) => normalizeTable(t).table.rows.map((r) => r.period);
const roleOf = (label: string, type: RoleColumn["type"]) =>
  columnCandidates({ name: "c", label, type, position: 0, rows: 40, non_null: 40, distinct: 9, min: "1", max: "900", top: [] })[0]?.role;

describe("a date written across columns", () => {
  it("day, month name and year are one date", () => {
    const n = normalizeTable(
      table(["Day", "Month", "Year", "Qty"], [5, "January", 2022, 3], [28, "February", 2022, 4], [31, "June", 2022, 1]),
    );
    expect(n.table.rows.map((r) => r.values.at(-1))).toEqual(["2022-01-05", "2022-02-28", null]);
    expect(n.periodColumn).toBe("date");
    expect(n.table.columns.at(-1)).toMatchObject({ type: "date", made_from: ["year", "month", "day"] });
  });

  it("a month's name beside a year is that month, in any of the languages", () => {
    expect(periods(table(["bulan", "tahun"], ["april", 2023], ["desember", 2023]))).toEqual(["2023-04", "2023-12"]);
    expect(periods(table(["Monat", "Jahr"], ["März", 2024], ["Oktober", 2024]))).toEqual(["2024-03", "2024-10"]);
    expect(periods(table(["Месяц", "Год"], ["январь", 2024], ["май", 2024]))).toEqual(["2024-01", "2024-05"]);
  });

  it("is not made beside a real date, from month numbers alone, or from values that are no months", () => {
    const made = (t: TableRegion) => normalizeTable(t).table.columns.some((c) => c.made_from);
    expect(made(table(["Date", "Month", "Year"], ["2024-01-05", "January", 2024], ["2024-02-05", "February", 2024]))).toBe(false);
    expect(made(table(["Month", "Year"], [1, 2024], [2, 2024]))).toBe(false);
    expect(made(table(["Month", "Year"], ["January", 2024], ["Total", 2024]))).toBe(false);
  });
});

describe("headers in other languages", () => {
  it.each([
    ["pemasukan", "currency", "amount"],
    ["harga", "currency", "unit_price"],
    ["jumlah terjual", "integer", "quantity"],
    ["nama produk", "category", "product"],
    ["Umsatz", "currency", "amount"],
    ["Cantidad", "integer", "quantity"],
    ["Preço unitário", "currency", "unit_price"],
    ["Chiffre d'affaires", "currency", "amount"],
    ["Müşteri", "category", "customer"],
  ] as const)("%s", (label, type, role) => expect(roleOf(label, type)).toBe(role));

  it("money words make money columns; English words that look alike stay what they are", () => {
    expect(["pemasukan", "Umsatz", "Precio unitario"].map(isMoneyHeader)).toEqual([true, true, true]);
    expect(["data", "set", "out", "tag"].map((w) => monthNumber(w))).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe("sales counted in units", () => {
  it("are a quantity, not money", () => {
    expect(["daily_unit_sales", "Units sold", "Sales volume", "sales_kg"].map(isMoneyHeader)).toEqual([false, false, false, false]);
    expect(roleOf("daily_unit_sales", "decimal")).toBe("quantity");
    expect(["Net sales", "Unit sales price", "Sales amount, kg"].map(isMoneyHeader)).toEqual([true, true, true]);
  });

  it("last year's units and their difference are not this row's quantity", () => {
    expect(roleOf("previous_year_daily_unit_sales", "decimal")).toBe("measure");
    expect(roleOf("percentage_difference_daily_unit_sales", "decimal")).toBe("measure");
  });
});

it("a growth above 100% is no error; a refund rate above 100% is", async () => {
  const text = [
    "Date,Refund rate,YoY growth %",
    ...Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, "0")}-01,${i ? 4.5 : 140.5},${200.5 + i}`),
  ];
  const ws = await Workspace.open();
  try {
    const summary = await profileJob(ws, await ingest([{ name: "a.csv", bytes: new TextEncoder().encode(text.join("\n")) }]), {
      today: "2026-07-01",
    });
    expect(summary.issues.filter((i) => i.kind === "rate_above_100").map((i) => i.column_name)).toEqual(["refund_rate"]);
  } finally {
    ws.close();
  }
});
