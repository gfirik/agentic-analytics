// Months across the columns (ingestion spec §3.5): month names, label columns, parents and left-out columns.
import { describe, expect, it } from "vitest";
import { detectTables, type Grid, monthNumber, periodLabel } from "../src/index.ts";
import type { Cell } from "../src/types.ts";

const cell = (v: string | number | null): Cell | undefined =>
  v === null ? undefined : typeof v === "number" ? { v, t: "n" } : { v, t: "s" };
const grid = (rows: (string | number | null)[][]): Grid => ({
  hidden: false,
  r0: 0,
  c0: 0,
  cells: rows.map((r) => r.map(cell)),
  merges: [],
});
const pivot = (rows: (string | number | null)[][]) => detectTables(grid(rows))[0];
const detail = (rows: (string | number | null)[][]) =>
  pivot(rows)
    ?.rows.filter((r) => !r.is_total)
    .map((r) => r.cells.map((c) => c.v));
const periods = (header: string[], title?: string) => [
  ...new Set(
    detail([
      ...(title ? [[title]] : []),
      ["Клиент", ...header],
      ["a", ...header.map(() => 1)],
      ["b", ...header.map(() => 2)],
      ["c", ...header.map(() => 3)],
    ])?.map((r) => r[1]),
  ),
];

describe("month names", () => {
  it.each([
    ["january", 1],
    ["янв", 1],
    ["февр", 2],
    ["сентября", 9],
    ["нояб", 11],
    ["yan", 1],
    ["sentabr", 9],
    ["noy", 11],
    ["феврал", 2],
    ["сентябр", 9],
    ["декабр", 12],
  ])("%s is month %d", (w, m) => expect(monthNumber(w as string)).toBe(m));

  it.each(["янв.26", "Янв 2026", "01.2026", "2026-01", "2026 yil yanvar", "январь 2026 г.", "Jan-26", "Q1 2026"])(
    "%s is a period label",
    (s) => expect(periodLabel(s)).toBeDefined(),
  );
  it.each(["Март Групп", "Summary", "avg price"])("%s is not", (s) => expect(periodLabel(s)).toBeUndefined());

  it("takes the year from the header, or from the title when the header has none", () => {
    const iso = ["2026-01-01", "2026-02-01", "2026-03-01"];
    expect(periods(["01.2026", "02.2026", "03.2026"])).toEqual(iso);
    expect(periods(["янв.26", "февр.26", "мар.26"])).toEqual(iso);
    expect(periods(["Январь", "Февраль", "Март"], "Период: 01.01.2026 - 31.03.2026")).toEqual(iso);
    expect(periods(["Yanvar", "Fevral", "Mart"], "2026 yil")).toEqual(iso);
    // Two years, or months that run past December: the year is not guessed.
    expect(periods(["Jan", "Feb", "Mar"], "2025 and 2026")).toEqual(["Jan", "Feb", "Mar"]);
    expect(periods(["Nov", "Dec", "Jan"], "2026")).toEqual(["Nov", "Dec", "Jan"]);
  });

  it("reads avg as August only beside Uzbek month names", () => {
    expect(periods(["Iyun", "Iyul", "Avg", "Sen"], "2026")).toContain("2026-08-01");
    expect(periods(["May", "Jun", "Jul", "Avg"], "2026")).toEqual(["2026-05-01", "2026-06-01", "2026-07-01"]);
  });

  it("reads real date cells as month headers", () => {
    const d = (v: string): Cell => ({ v, t: "d" });
    const g = grid([["Клиент"], ["a", 1, 2, 3], ["b", 4, 5, 6], ["c", 7, 8, 9]]);
    g.cells[0]?.push(d("2026-01-01"), d("2026-02-01"), d("2026-03-01"));
    expect(detectTables(g)[0]?.transposed).toBe(true);
  });
});

describe("wide tables", () => {
  const months = ["Jan 2026", "Feb 2026", "Mar 2026"];

  it("keeps every label column and names the columns it leaves out", () => {
    const rows = [
      ["№", "Клиент", "Товар", ...months, "Итого", "Комментарий"],
      [1, "a", "tea", 1, 2, 3, 6, "x"],
      [2, "a", "coffee", 4, 5, 6, 15, "y"],
      [3, "b", "tea", 7, 8, 9, 24, "z"],
    ];
    const t = pivot(rows);
    expect(t?.columns.map((c) => c.name)).toEqual(["Клиент", "Товар", "period", "value"]);
    expect(detail(rows)?.[0]).toEqual(["a", "tea", "2026-01-01", 1]);
    expect(detail(rows)).toHaveLength(9);
    expect(t?.checks?.filter((c) => c.kind === "column_left_out").map((c) => [c.column, c.severity])).toEqual([
      ["№", "medium"],
      ["Итого", "low"],
      ["Комментарий", "medium"],
    ]);
  });

  it("does not pivot when two columns name the same month", () => {
    const rows = [
      ["Клиент", "Jan 2026 / Qty", "Jan 2026 / Sum", "Feb 2026 / Sum"],
      ["a", 1, 2, 3],
      ["b", 4, 5, 6],
      ["c", 7, 8, 9],
    ];
    expect(pivot(rows)?.transposed).toBe(false);
    expect(pivot(rows)?.checks?.[0]?.kind).toBe("repeated_period");
  });

  it("leaves a quarter column out of a table of months", () => {
    const t = pivot([
      ["Клиент", ...months, "Q1 2026"],
      ["a", 1, 2, 3, 6],
      ["b", 1, 2, 3, 6],
      ["c", 1, 2, 3, 6],
    ]);
    expect(t?.rows.filter((r) => !r.is_total)).toHaveLength(9);
  });

  const nested = [
    ["Контрагент / Номенклатура", ...months],
    ["Альфа", 5, 7, 9],
    ["tea", 2, 3, 4],
    ["coffee", 3, 4, 5],
    ["Бета", 11, 13, 15],
    ["tea", 5, 6, 7],
    ["coffee", 6, 7, 8],
  ];

  it("splits nested parent and child rows when every parent equals the sum of its children", () => {
    const t = pivot(nested);
    expect(t?.columns.map((c) => c.name)).toEqual(["Контрагент", "Номенклатура", "period", "value"]);
    expect(detail(nested)?.[0]).toEqual(["Альфа", "tea", "2026-01-01", 2]);
    expect(detail(nested)).toHaveLength(12);
    expect(t?.rows.filter((r) => r.is_parent)).toHaveLength(6);
  });

  it("keeps the rows as they are when one parent does not add up, and says so", () => {
    const broken = nested.map((r) => [...r]);
    (broken[4] as (string | number)[])[2] = 14;
    const t = pivot(broken);
    expect(t?.columns.map((c) => c.name)).toEqual(["Контрагент / Номенклатура", "period", "value"]);
    expect(detail(broken)).toHaveLength(18);
    expect(t?.checks?.some((c) => c.kind === "possible_subtotals")).toBe(true);
  });

  it("splits parents whose figures are written as money text", () => {
    const money = nested.map((r, i) => (i ? r.map((v) => (typeof v === "number" ? `$${v},000` : v)) : r));
    expect(pivot(money)?.columns.map((c) => c.name)).toEqual(["Контрагент", "Номенклатура", "period", "value"]);
  });

  it("reads money text in the sheet's own style: 0,500 is half when the sheet writes decimals with a comma", () => {
    const rows = [
      ["Контрагент / Номенклатура", ...months],
      ["Альфа", "2,000", "3,000", "4,250"],
      ["tea", "0,500", "1,000", "2,000"],
      ["coffee", "1,500", "2,000", "2,25"],
      ["Бета", "5,000", "7,000", "9,000"],
      ["tea", "0,500", "3,000", "4,000"],
      ["coffee", "4,500", "4,000", "5,000"],
    ];
    expect(pivot(rows)?.columns.map((c) => c.name)).toEqual(["Контрагент", "Номенклатура", "period", "value"]);
  });

  it("does not take flat monthly fees that happen to add up for subtotals", () => {
    const flat = [
      ["Клиент", ...months],
      ["a", 100, 100, 100],
      ["b", 50, 50, 50],
      ["c", 50, 50, 50],
    ];
    expect(pivot(flat)?.transposed).toBe(true);
    expect(pivot(flat)?.checks).toBeUndefined();
  });
});
