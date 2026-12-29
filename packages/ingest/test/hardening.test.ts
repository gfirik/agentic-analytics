// Files that used to crash the job, hang it or be misread: each rule of ingestion spec §1–4.

import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { parseEmail } from "../src/docs/eml.ts";
import { columnDecimal, detectTables, type Grid, ingest } from "../src/index.ts";
import type { Cell } from "../src/types.ts";

const utf8 = (s: string) => new TextEncoder().encode(s);
const csv = (rows: (string | number)[][], d = ",") => utf8(rows.map((r) => r.join(d)).join("\n"));
const cell = (v: string | number | null): Cell | undefined =>
  v === null ? undefined : typeof v === "number" ? { v, t: "n" } : /^\d{4}-\d{2}-\d{2}$/.test(v) ? { v, t: "d" } : { v, t: "s" };
const grid = (rows: (string | number | null)[][]): Grid => ({
  hidden: false,
  r0: 0,
  c0: 0,
  cells: rows.map((r) => r.map(cell)),
  merges: [],
});
const book = (sheets: Record<string, XLSX.WorkSheet>) => {
  const wb = XLSX.utils.book_new();
  for (const [n, ws] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, ws, n);
  return new Uint8Array(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer);
};
const totalFlagsOf = (rows: (string | number | null)[][]) => detectTables(grid(rows))[0]?.rows.map((r) => r.is_total);

/** Far above any of these on a slow CI machine, far below what a reader that re-reads its input would take. */
const LIMIT_MS = 20_000;

describe("values that must stay as written", () => {
  it("keeps a digit string longer than fifteen digits as text (an account number is not a quantity)", async () => {
    const res = await ingest([
      {
        name: "a.csv",
        bytes: csv([
          ["Account", "Amount"],
          ["20208000900123456001", 5],
          ["20208000900123456002", 6],
          ["20208000900123456003", 7],
          ["20208000900123456004", 8],
          ["123456789012345", 9],
        ]),
      },
    ]);
    expect(res.tables[0]?.rows.map((r) => r.cells[0]?.v)).toEqual([
      "20208000900123456001",
      "20208000900123456002",
      "20208000900123456003",
      "20208000900123456004",
      123456789012345,
    ]);
  });

  it("keeps month.year text such as 10.2026 as text, not a decimal", async () => {
    const res = await ingest([
      {
        name: "a.csv",
        bytes: csv([
          ["Month", "Amount"],
          ["09.2026", 1],
          ["10.2026", 2],
          ["11.2026", 3],
        ]),
      },
    ]);
    expect(res.tables[0]?.rows.map((r) => r.cells[0]?.v)).toEqual(["09.2026", "10.2026", "11.2026"]);
  });

  it("reads a date-formatted cell holding an impossible serial as its number, not as a damaged workbook", async () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ["Item", "Amount"],
      ["a", 1],
      ["b", 3_000_000],
      ["c", 3],
    ]);
    (ws.B3 as XLSX.CellObject).z = "dd.mm.yyyy";
    const res = await ingest([{ name: "a.xlsx", bytes: book({ S: ws }) }]);
    expect(res.files[0]?.status).toBe("ingested");
    expect(res.tables[0]?.rows.map((r) => r.cells[1]?.v)).toEqual([1, 3_000_000, 3]);
  });

  it("strips control and bidi characters from cells, headers, sheet names and document text", async () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ["Na\u0001me", "Amount"],
      ["Ac\u001b]0;x\u0007me", 1],
      ["B\u202eta", 2],
      ["C", 3],
    ]);
    const res = await ingest([
      { name: "a.xlsx", bytes: book({ "Sh\u202eeet": ws }) },
      { name: "b.txt", bytes: utf8("hello\u001b[31m world\u2066!\n") },
    ]);
    expect(res.tables[0]?.sheet).toBe("Sheet");
    expect(res.tables[0]?.columns.map((c) => c.name)).toEqual(["Name", "Amount"]);
    expect(res.tables[0]?.rows.map((r) => r.cells[0]?.v)).toEqual(["Ac]0;xme", "Bta", "C"]);
    expect(res.documents[0]?.text).toBe("hello[31m world!\n");
  });
});

describe("total rows", () => {
  it.each(["Итог Альфа", "Альфа Итог", "Итого за март", "Общий итог", "Grand total", "Total:", "Total revenue", "Subtotal North"])(
    "%s is a total row",
    (label) => {
      expect(
        totalFlagsOf([
          ["Client", "Amount"],
          ["a", 1],
          ["b", 2],
          ["c", 3],
          [label, 6],
        ]),
      ).toEqual([false, false, false, true]);
    },
  );

  it("a client named Total Energies is not a total row", () => {
    const dated = [
      ["Date", "Client", "Amount"],
      ["2026-01-05", "a", 1],
      ["2026-01-06", "Total Energies", 2],
      ["2026-01-07", "c", 3],
    ];
    expect(totalFlagsOf(dated)).toEqual([false, false, false]);
    expect(
      totalFlagsOf([
        ["Client", "Amount"],
        ["a", 1],
        ["Total Energies", 2],
        ["c", 3],
        ["d", 4],
      ]),
    ).toEqual([false, false, false, false]);
  });

  it("an unknown 'Total X' row that sums the rows above, or leaves the date empty, is a total", () => {
    expect(
      totalFlagsOf([
        ["Client", "Amount"],
        ["a", 1],
        ["b", 2],
        ["c", 3],
        ["Total North", 6],
      ])?.[3],
    ).toBe(true);
    expect(
      totalFlagsOf([
        ["Date", "Client", "Amount"],
        ["2026-01-05", "a", 1],
        ["2026-01-06", "b", 2],
        ["2026-01-07", "c", 3],
        [null, "Total North", 9],
      ])?.[3],
    ).toBe(true);
  });

  it("stays fast when the first column is mostly blank", () => {
    const rows: (string | number | null)[][] = [["№", "Item", "Amount"]];
    for (let i = 0; i < 40_000; i++) rows.push([null, `i${i}`, i]);
    const t0 = Date.now();
    detectTables(grid(rows));
    expect(Date.now() - t0).toBeLessThan(3000);
  });
});

describe("limits and messages", () => {
  it("has a cell budget for the whole workbook, not only per sheet", async () => {
    const sheets = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`s${i}`, { A1: { t: "n", v: 1 }, T99999: { t: "n", v: 2 }, "!ref": "A1:T99999" }]),
    );
    const bytes = book(sheets);
    const t0 = Date.now();
    const res = await ingest([{ name: "a.xlsx", bytes }]);
    expect(res.issues.filter((i) => i.kind === "too_many_cells").length).toBe(18);
    expect(Date.now() - t0).toBeLessThan(10_000);
  });

  it("says which file has too few rows and what the minimum is", async () => {
    const res = await ingest([
      {
        name: "tiny.csv",
        bytes: csv([
          ["Date", "Amount"],
          ["2026-01-01", 1],
          ["2026-01-02", 2],
        ]),
      },
    ]);
    expect(res.issues).toEqual([
      expect.objectContaining({
        kind: "no_tables_found",
        cause: "too_few_rows",
        message: '"tiny.csv" has too few rows to read as a table: it needs at least 3 data rows under the header',
      }),
    ]);
  });

  it("strips tags from an HTML-only email in linear time", async () => {
    const eml = `From: a@b.co\nTo: c@d.co\nSubject: x\nContent-Type: text/html\n\n${"<".repeat(1_000_000)}`;
    const t0 = Date.now();
    await parseEmail(utf8(eml));
    expect(Date.now() - t0).toBeLessThan(LIMIT_MS);
  });
});

describe("encodings and title lines", () => {
  const rows = "Дата;Контрагент;Сумма\r\n01.01.2026;Альфа;10\r\n02.01.2026;Бета;20\r\n03.01.2026;Гамма;30\r\n";
  const cp1251 = (s: string) =>
    Uint8Array.from(
      [...s].map((ch) => {
        const c = ch.codePointAt(0) ?? 0;
        return c < 128 ? c : c - 0x410 + 0xc0;
      }),
    );
  const names = async (bytes: Uint8Array) => (await ingest([{ name: "a.csv", bytes }])).tables[0]?.rows.map((r) => r.cells[1]?.v);

  it("reads a Windows-1251 file", async () => expect(await names(cp1251(rows))).toEqual(["Альфа", "Бета", "Гамма"]));
  it("reads UTF-16 with a byte order mark, either endianness", async () => {
    const le = new Uint8Array(Buffer.from(`﻿${rows}`, "utf16le"));
    const be = new Uint8Array(Buffer.from(`﻿${rows}`, "utf16le").swap16());
    for (const b of [le, be]) expect(await names(b)).toEqual(["Альфа", "Бета", "Гамма"]);
  });
  it("does not take Western European bytes for Cyrillic", async () => {
    const latin1 = new Uint8Array(
      Buffer.from("Date;Café;Montant\n01.01.2026;Été à Orléans;5\n02.01.2026;Zoë;6\n03.01.2026;Noël;7\n", "latin1"),
    );
    const res = await ingest([{ name: "a.csv", bytes: latin1 }]);
    expect(res.files[0]?.status).toBe("rejected");
    expect(res.issues[0]?.cause).toBe("not_utf8");
  });

  it.each(["Продажи за период\r\n\r\n", "Продажи за период;;\r\n;;\r\n", "Отчёт, склад 1\r\nПериод: 2026\r\n"])(
    "skips title lines above a CSV header (%j)",
    async (title) => expect(await names(utf8(title + rows))).toEqual(["Альфа", "Бета", "Гамма"]),
  );
});

describe("files that used to freeze the reader", () => {
  const quick = <T>(f: () => T): T => {
    const t0 = performance.now();
    const out = f();
    expect(performance.now() - t0).toBeLessThan(LIMIT_MS);
    return out;
  };

  it("a long column that mixes 1.234 and 950", () => {
    const cells = Array.from({ length: 200_000 }, (_, i) => (i % 2 ? "1.234" : 950));
    expect(quick(() => columnDecimal(cells))).toEqual({ decimal: ",", doubt: true });
  });

  it("a merged range far larger than the sheet, or thousands of them over each other", () => {
    const rows = Array.from({ length: 1000 }, (_, i) => [`c${i}`, i, i * 2]);
    const all = { s: { r: 0, c: 3 }, e: { r: 1_048_575, c: 16_383 } };
    const sheet = { ...grid([["Client", "Qty", "Amount"], ...rows]), merges: [all] };
    expect(quick(() => detectTables(sheet))[0]?.rows).toHaveLength(1000);
    const over = { s: { r: 0, c: 0 }, e: { r: 1000, c: 2 } };
    quick(() => detectTables({ ...sheet, merges: Array.from({ length: 20_000 }, () => over) }));
  });

  it("a double-spaced CSV is one table", async () => {
    const lines = Array.from({ length: 8000 }, (_, i) => `2026-01-${String((i % 28) + 1).padStart(2, "0")},Acme,North,${i}`);
    const t0 = performance.now();
    const res = await ingest([{ name: "a.csv", bytes: utf8(["date,client,region,amount", ...lines].join("\n\n")) }]);
    expect(performance.now() - t0).toBeLessThan(LIMIT_MS);
    expect(res.tables).toHaveLength(1);
    expect(res.tables[0]?.rows).toHaveLength(8000);
  });

  it.each([
    ["names", "client,city"],
    ["a title above it", "Costs by city\nclient,city"],
    ["years", "client,2024,2025"],
    ["dates", "client,2025-01-01,2025-02-01"],
    ["months", "client,01.2025,02.2025"],
  ])("two tables in one CSV are still two: a second header of %s", async (_name, header) => {
    const wide = header.split(",").length;
    const rows = ["a", "b", "c", "d"].map((x, i) => [x, ...Array.from({ length: wide - 1 }, () => i + 3)].join(","));
    const text = ["region,sales", "r1,1", "r2,2", "r3,3", "", header, ...rows].join("\n");
    const res = await ingest([{ name: "a.csv", bytes: utf8(text) }]);
    expect(res.tables.map((t) => t.rows.length)).toEqual([3, expect.any(Number)]);
  });

  it("a blank row inside a CSV table is not a new table", async () => {
    const text = "region,sales,cost\nr1,1,1\nr2,2,2\nr3,3,3\n\nr4,4,4\nr5,5,5\nr6,6,6\nr7,7,7\n";
    const res = await ingest([{ name: "a.csv", bytes: utf8(text) }]);
    expect(res.tables.map((t) => t.rows.length)).toEqual([7]);
  });

  it("a year of daily blocks stays a table a day", () => {
    const day = (d: number) => [["Item", "Qty", "Amount"], ...Array.from({ length: 8 }, (_, i) => [`x${i}`, i + d, i * 2]), []];
    expect(quick(() => detectTables(grid(Array.from({ length: 365 }, (_, d) => day(d)).flat())))).toHaveLength(365);
  });

  it("side by side, a column that turns mixed far down loses nothing", () => {
    const rows = Array.from({ length: 2000 }, (_, i) => [`a${i}`, i, i, null, `p${i}`, i > 300 && i % 2 ? "n/a" : i]);
    const tables = detectTables(grid([["a", "b", "c", null, "p", "q"], ...rows]));
    expect(tables.flatMap((t) => t.columns.map((c) => c.name))).toEqual(expect.arrayContaining(["a", "b", "c", "p", "q"]));
  });

  it("thousands of blank rows between rows of text", () => {
    quick(() => detectTables(grid(Array.from({ length: 6000 }, (_, i) => (i % 2 ? [] : [`a${i}`, `b${i}`, `c${i}`])))));
  });

  it("a wide header over short rows", () => {
    const rows = [Array.from({ length: 4000 }, (_, i) => `h${i}`), ...Array.from({ length: 4000 }, (_, i) => [`a${i}`, i])];
    quick(() => detectTables(grid(rows), { headerFirstRow: true }));
  });
});
