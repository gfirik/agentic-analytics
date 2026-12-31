// Shapes met in public files of real businesses (a batik shop in Indonesia, a Greek dairy): headers in other languages, a
// date written across columns, and sales counted in units.
import { anyMonthNumber, type Cell, ingest, type TableRegion } from "@agentic-analytics/ingest";
import { Workspace } from "@agentic-analytics/store";
import { describe, expect, it } from "vitest";
import { profileJob } from "../src/index.ts";
import { normalizeTable } from "../src/normalize.ts";
import { isMoneyHeader, salesInUnits } from "../src/roles/money.ts";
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
    const n = normalizeTable(table(["Day", "Month", "Year", "Qty"], [5, "January", 2022, 3], [28, "February", 2022, 4]));
    expect(n.table.rows.map((r) => r.values.at(-1))).toEqual(["2022-01-05", "2022-02-28"]);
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

describe("a date inside the name of a 1C document", () => {
  const doc = (n: number, when: string) => `Реализация товаров и услуг 0000${n} от ${when}`;
  it("is the row's date, beside the document it came from", () => {
    const n = normalizeTable(
      table(["Документ", "Контрагент", "Сумма"], [doc(1, "05.01.2025 12:00:00"), "Лотос", 10], [doc(2, "17.02.2025 9:30:00"), "Лотос", 20]),
    );
    expect(n.table.rows.map((r) => r.period)).toEqual(["2025-01", "2025-02"]);
    expect(n.table.rows.map((r) => r.values.at(-1))).toEqual(["2025-01-05", "2025-02-17"]);
    expect(n.table.columns.at(-1)).toMatchObject({ type: "date", label: "Date (Документ)", made_from: ["dokument"] });
    expect(n.table.rows[0]?.values[0]).toBe(doc(1, "05.01.2025 12:00:00"));
  });
  it("is not made beside a real date, from a contract, or when some rows have none", () => {
    const made = (t: TableRegion) => normalizeTable(t).table.columns.some((c) => c.made_from);
    expect(made(table(["Дата", "Документ"], ["05.01.2025", doc(1, "05.01.2025")], ["06.01.2025", doc(2, "06.01.2025")]))).toBe(false);
    expect(made(table(["Договор", "Сумма"], ["№ 5 от 01.02.2024", 10], ["№ 6 от 03.02.2024", 20]))).toBe(false);
    expect(made(table(["Документ", "Сумма"], ["Договор № 5 от 01.02.2024", 10], ["Договор № 6 от 03.02.2024", 20]))).toBe(false);
    expect(made(table(["Документ", "Сумма"], [doc(1, "05.01.2025"), 10], ["Ввод остатков", 20]))).toBe(false);
    expect(made(table(["Документ", "Сумма"], [doc(1, "35.01.2025"), 10], [doc(2, "06.01.2025"), 20]))).toBe(false);
  });
});

describe("Uzbek headings", () => {
  it("miqdor is the quantity, in both alphabets", () => {
    expect(roleOf("Miqdor", "integer")).toBe("quantity");
    expect(roleOf("Миқдор", "integer")).toBe("quantity");
  });
});

describe("a day column that is no day of the month", () => {
  const made = (t: TableRegion) => normalizeTable(t).table.columns.find((c) => c.made_from)?.made_from;
  it("a weekday, a tag or a diameter is not the day", () => {
    expect(made(table(["Year", "Month", "Day of Week"], [2025, 1, 3], [2025, 2, 5]))).toBeUndefined();
    expect(made(table(["Год", "Месяц", "День недели"], [2025, 1, 3], [2025, 2, 5]))).toBeUndefined();
    expect(made(table(["Year", "Month", "Tag"], [2025, 1, 3], [2025, 2, 17]))).toBeUndefined();
    expect(made(table(["Jahr", "Monat", "Tag"], [2025, 1, 3], [2025, 2, 17]))).toEqual(["jahr", "monat", "tag"]);
    expect(made(table(["Year", "Month", "Day of month"], [2025, 1, 3], [2025, 2, 17]))).toHaveLength(3);
  });

  it("a Day that never passes 7 is a weekday's number", () => {
    const rows = Array.from({ length: 60 }, (_, i) => [2025, (i % 12) + 1, (i % 7) + 1]);
    expect(made(table(["Year", "Month", "Day"], ...rows))).toBeUndefined();
    expect(made(table(["Year", "Month", "Day"], ...rows, [2025, 12, 8]))).toHaveLength(3);
  });

  it("rows with a blank or impossible day keep their month", () => {
    expect(periods(table(["Year", "Month", "Day"], [2025, "February", 31], [2025, "March", ""]))).toEqual(["2025-02", "2025-03"]);
    expect(made(table(["Year", "Month", "Day"], [2025, 2, 31], [2025, 3, 1]))).toBeUndefined();
  });

  it("a fiscal year is not the calendar's, and the sale's year is found beside a model's", () => {
    expect(made(table(["Fiscal Year", "Month"], [2025, "July"], [2025, "August"]))).toBeUndefined();
    expect(made(table(["Model Year", "Sale Year", "Sale Month"], [2019, 2025, "July"], [2020, 2025, "May"]))).toEqual([
      "sale_year",
      "sale_month",
    ]);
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
    expect(["data", "set", "out", "tag"].map((w) => anyMonthNumber(w))).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe("sales counted in units", () => {
  it("are a quantity, not money", () => {
    expect(["daily_unit_sales", "Units sold", "Sales volume", "sales_kg"].map(isMoneyHeader)).toEqual([false, false, false, false]);
    expect(roleOf("daily_unit_sales", "decimal")).toBe("quantity");
    expect(["Net sales", "Unit sales price", "Sales amount, kg"].map(isMoneyHeader)).toEqual([true, true, true]);
  });

  it("a header that states money, an id or something said of the units is neither", () => {
    expect(
      ["Unit sales (EUR)", "Volume Sales $", "Unit sales, UZS", "Unit Sales (IDR)", "Volume sales (dollars)"].every(isMoneyHeader),
    ).toBe(true);
    expect(roleOf("Unit Sales (EUR)", "currency")).toBe("amount");
    for (const h of ["Sales Unit ID", "Units sold tax", "Profit on units sold", "Sales Volume Rank", "Sales Unit"])
      expect(salesInUnits(h), h).toBeUndefined();
    expect(["Units sold YTD", "Units sold target"].map((h) => salesInUnits(h)?.own)).toEqual([false, false]);
  });

  it("an Indonesian total price is money, and a bare jumlah is left open", () => {
    expect(roleOf("Jumlah Harga", "currency")).toBe("amount");
    expect(roleOf("Jumlah", "integer")).toBe("measure");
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
