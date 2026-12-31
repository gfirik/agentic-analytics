// Shapes met in public files of real businesses: a table a year with units and no money, and months named in a column.
import { ingest } from "@agentic-analytics/ingest";
import { profileJob } from "@agentic-analytics/profile";
import { Workspace } from "@agentic-analytics/store";
import { afterEach, describe, expect, it } from "vitest";
import { groupingColumns, measuredAlone, salesKpiPack } from "../src/index.ts";

const open: Workspace[] = [];
afterEach(() => {
  for (const w of open.splice(0)) w.close();
});
async function read(files: Record<string, string>) {
  const ws = await Workspace.open();
  open.push(ws);
  const list = Object.entries(files).map(([name, text]) => ({ name, bytes: new TextEncoder().encode(text) }));
  return profileJob(ws, await ingest(list), { today: "2026-07-01" });
}
const MONTHS = ["January", "February", "March", "April", "May", "June"];

describe("units sold with no money column", () => {
  const year = (y: number) =>
    [
      "Day,Month,Year,daily_unit_sales,previous_year_daily_unit_sales",
      ...MONTHS.flatMap((m, i) => [`3,${m},${y},${50 + i},40`, `17,${m},${y},${90 - i},41`]),
    ].join("\n");

  it("are measured as units by the day they were sold, over a file for each year", async () => {
    const summary = await read({ "milk 2024.csv": year(2024), "milk 2025.csv": year(2025) });
    expect(summary.tables).toMatchObject([{ name: "t_u1", members: ["T1", "T2"], detail_rows: 24 }]);
    const pack = salesKpiPack(summary);
    expect(pack.defs).toMatchObject([{ id: "units", unit: "count", expression: "daily_unit_sales", time_column: "date", table: "t_u1" }]);
    expect(measuredAlone(summary, pack.defs)).toBeUndefined();
  });

  it("one file has nothing to say about others", async () => {
    const summary = await read({ "milk 2025.csv": year(2025) });
    expect(measuredAlone(summary, salesKpiPack(summary).defs)).toBeUndefined();
  });
});

it("a shop's month names are its dates, and never a group that a change comes from", async () => {
  const rows = MONTHS.flatMap((_, i) =>
    ["kain", "selendang"].map(
      (p) => `${["januari", "februari", "maret", "april", "mei", "juni"][i]},2025,${p},${i + 2},1000,${(i + 2) * 1000}`,
    ),
  );
  const summary = await read({ "toko.csv": ["bulan,tahun,nama produk,jumlah terjual,harga,pemasukan", ...rows].join("\n") });
  const pack = salesKpiPack(summary);
  expect(pack.defs.find((d) => d.id === "revenue")).toMatchObject({
    expression: "pemasukan",
    time_column: "date",
    dimensions: ["nama_produk"],
  });
  expect(groupingColumns(summary.tables[0] as never)).toEqual(["nama_produk"]);
});

it("cancelled units are not sold, and customers named like months stay customers", async () => {
  const names = ["April", "May", "June", "Jan", "August", "Ben", "Tom"];
  const rows = Array.from(
    { length: 84 },
    (_, i) => `2025-${String((i % 12) + 1).padStart(2, "0")}-05,${names[i % 7]},${(i % 9) + 1},${i % 10 ? "paid" : "cancelled"}`,
  );
  const summary = await read({ "a.csv": ["Date,Customer,Units Sold,Status", ...rows].join("\n") });
  expect(salesKpiPack(summary).defs).toMatchObject([
    { id: "units", dimensions: ["customer"], filters: [expect.stringContaining("'cancelled'")] },
  ]);
});

it("units across months are not revenue, whatever the language of the file's name", async () => {
  const text = "Producto,Enero 2025,Febrero 2025,Marzo 2025,Abril 2025\nPan,1,2,3,4\nLeche,5,6,7,8\nQueso,3,4,3,5\nMiel,9,8,7,6\n";
  expect(salesKpiPack(await read({ "unidades vendidas.csv": text })).defs).toEqual([]);
  expect(salesKpiPack(await read({ "stock market cafe sales.csv": text })).defs[0]?.id).toBe("revenue");
});
