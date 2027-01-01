// Grouped reports with a single group (ingestion spec §3.6): one warehouse over its goods must not count twice.
import { describe, expect, it } from "vitest";
import { splitJoined, unnest } from "../src/nested.ts";
import type { Cell, TableRow } from "../src/types.ts";

const cell = (v: string | number): Cell => (typeof v === "number" ? { v, t: "n" } : { v, t: "s" });
const columns = ["Goods", "Quantity", "Amount"].map((name, i) => ({ name, letter: "ABC"[i] as string }));
const headers = columns.map((c) => [c.name]);
const rowsOf = (list: (string | number)[][], totals = 0): TableRow[] =>
  list.map((r, i) => ({ row: i + 2, cells: r.map(cell), is_total: i >= list.length - totals }) as TableRow);
const goods = [1, 2, 3, 4, 5].map((i) => [`Item ${i}`, i * 4, i * 1000]);
const read = (rows: TableRow[], level: (row: number) => number = () => 0) => unnest({ columns, headers, rows, levelOf: level });
const counted = (r: ReturnType<typeof read>) =>
  r && "rows" in r ? r.rows.filter((x) => !x.is_total).reduce((a, x) => a + Number(x.cells.at(-1)?.v), 0) : undefined;

describe("one group over all the rows", () => {
  const list = [["Main store", 60, 15000], ...goods];
  it("is told by the file's own grouping, by two columns that agree, or by the printed total", () => {
    expect(counted(read(rowsOf(list), (row) => (row === 2 ? 0 : 1)))).toBe(15000);
    expect(counted(read(rowsOf(list)))).toBe(15000);
    expect(counted(read(rowsOf([...list, ["Total", 60, 15000]], 1)))).toBe(15000);
  });

  it("with two rows under it, as a slow month has", () => {
    expect(counted(read(rowsOf([["Main store", 12, 3000], ...goods.slice(0, 2)]), (row) => (row === 2 ? 0 : 1)))).toBe(3000);
  });

  it("is warned about when only one column says so, and a plain list is left alone", () => {
    const one = rowsOf(list.map((r) => [r[0] as string, r[0] === "Main store" ? 7 : (r[1] as number), r[2] as number]));
    expect(read(one)).toMatchObject({ check: { kind: "possible_subtotals" } });
    expect(read(rowsOf(goods))).toBeUndefined();
  });
});

describe("rows that equal the ones under them", () => {
  // 10 = 4 + 6 and 100 = 40 + 60: three such groups of three rows, among rows that never add up (each larger than the last).
  const groups = [1, 2, 3].flatMap(() => [
    ["Shop", 10, 100],
    ["Tea", 4, 40],
    ["Sugar", 6, 60],
  ]);
  const plain = (n: number) => Array.from({ length: n }, (_, i) => ["Tea", 20 + i, 300 + 7 * i]);
  it("are warned about when the groups hold a tenth of the list, and are chance in a long one", () => {
    expect(read(rowsOf([...groups, ...plain(80)]))).toMatchObject({ check: { kind: "possible_subtotals" } });
    expect(read(rowsOf([...groups, ...plain(82)]))).toBeUndefined();
  });
});

describe("a file made to keep the server busy", () => {
  it("is read in seconds, whatever its figures and spaces", () => {
    const zigzag = rowsOf(Array.from({ length: 40_000 }, (_, i) => (i % 2 ? ["B", -1, -1] : ["A", 1, 1])));
    const spaces = Array.from({ length: 8 }, () => [`a${" ".repeat(40_000)}b`, 1, 1]);
    const at = performance.now();
    read(zigzag);
    splitJoined(columns, rowsOf(spaces));
    expect(performance.now() - at).toBeLessThan(5_000);
  }, 60_000);
});
