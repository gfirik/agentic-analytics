// What owners' files really look like, end to end from bytes to the amounts that count: number styles, total rows and
// names that look like totals, dates and headers (ingestion §3.4, §3.5, §6). Expected sums are worked out by hand.
import { type Cell, detectTables, type Grid, ingest, type TableRegion } from "@agentic-analytics/ingest";
import { describe, expect, it } from "vitest";
import { normalizeTable } from "../src/index.ts";

type Row = (string | number | null)[];
const csv = async (text: string) => (await ingest([{ name: "f.csv", bytes: new TextEncoder().encode(text) }])).tables[0];
/** A worksheet as the reader sees it: date texts are date cells. */
const sheet = (rows: Row[], merges: Grid["merges"] = []) => {
  const cells = rows.map((r) =>
    r.map((v): Cell | undefined =>
      v === null ? undefined : { v, t: typeof v === "number" ? "n" : /^\d{4}-\d{2}-\d{2}$/.test(v) ? "d" : "s" },
    ),
  );
  const t = detectTables({ hidden: false, r0: 0, c0: 0, cells, merges })[0];
  return t ? ({ ...t, id: "T1", file_id: "F1", sheet: "S" } satisfies TableRegion) : undefined;
};

async function read(found: TableRegion | undefined | Promise<TableRegion | undefined>, amount: string) {
  const t = await found;
  if (!t) throw new Error("no table");
  const { table, issues } = normalizeTable(t);
  const at = table.columns.findIndex((c) => c.name === amount);
  const sums: Record<string, number> = {};
  for (const r of table.rows)
    if (!r.is_total) sums[r.period ?? "-"] = Math.round(((sums[r.period ?? "-"] ?? 0) + Number(r.values[at] ?? 0)) * 100) / 100;
  return { sums, issues: issues.map((i) => i.kind), checks: (t.checks ?? []).map((c) => c.kind), types: table.columns.map((c) => c.type) };
}

describe("number styles", () => {
  it("a comma in a name is no evidence about decimals", async () => {
    const r = await read(
      csv(
        'date,customer,amount\n2026-01-05,"Smith, John","1,234"\n2026-01-09,"Doe, Jane","2,500"\n2026-02-05,"Smith, John","3,100"\n2026-02-07,"Lee, Ann",950\n',
      ),
      "amount",
    );
    expect(r.sums).toEqual({ "2026-01": 3734, "2026-02": 4050 });
  });

  it("German thousands are thousands: beside a decimal comma, and with a warning when only dots are there", async () => {
    const mixed = await read(
      csv("Datum;Kunde;Amount\n05.01.2026;A;1.234\n19.01.2026;B;2.500,50\n05.02.2026;A;3.100\n17.02.2026;C;950,25\n"),
      "amount",
    );
    expect(mixed.sums).toEqual({ "2026-01": 3734.5, "2026-02": 4050.25 });
    const dots = await read(csv("Datum;Kunde;Amount\n05.01.2026;A;12.000\n19.01.2026;B;14.500\n25.02.2026;A;9.000\n"), "amount");
    expect(dots.sums).toEqual({ "2026-01": 26500, "2026-02": 9000 });
    expect(dots.issues).toContain("ambiguous_number");
  });

  it("three-decimal measurements stay decimals", async () => {
    const r = await read(csv("date,item,weight\n2026-01-05,a,1.234\n2026-01-06,b,0.125\n2026-01-07,c,2.500\n"), "weight");
    expect(r.sums).toEqual({ "2026-01": 3.86 });
    expect(r.issues).not.toContain("ambiguous_number");
  });
});

describe("dots in numbers", () => {
  const col = async (text: string, name: string) => {
    const t = await csv(text);
    if (!t) throw new Error("no table");
    const { table } = normalizeTable(t);
    const at = table.columns.findIndex((c) => c.name === name);
    return table.rows.map((r) => r.values[at]);
  };

  it("are decimals when the file writes decimals with a dot, and in unit prices, weights and hours", async () => {
    const fuel =
      "date,station,price,liters,amount\n2026-01-05,a,1.459,40.123,58.54\n2026-01-06,b,1.479,35.200,52.06\n2026-01-07,c,1.489,20.111,29.95\n";
    expect(await col(fuel, "price")).toEqual([1.459, 1.479, 1.489]);
    expect(
      await col("date,item,sales,cost\n2026-01-05,a,12.345,3.21\n2026-01-06,b,11.500,2.20\n2026-01-07,c,10.125,1.05\n", "sales"),
    ).toEqual([12.345, 11.5, 10.125]);
    expect(await col("date,item,weight_kg\n2026-01-05,a,1.250\n2026-01-06,b,2\n2026-01-07,c,1.500\n", "weight_kg")).toEqual([1.25, 2, 1.5]);
    expect(await col("date,who,hours\n2026-01-05,a,7.500\n2026-01-06,b,8\n2026-01-07,c,6.250\n", "hours")).toEqual([7.5, 8, 6.25]);
    expect(await col("date,item,unit price\n2026-01-05,a,1.125\n2026-01-06,b,1.250\n2026-01-07,c,1.375\n", "unit_price")).toEqual([
      1.125, 1.25, 1.375,
    ]);
  });

  it("are thousands in a German table, which is still found as a table", async () => {
    const de = "Datum;Umsatz;Kosten\n05.01.2026;1.250;800\n19.01.2026;980;1.100\n25.02.2026;12.400;9.000\n26.02.2026;760;500\n";
    expect(await col(de, "umsatz")).toEqual([1250, 980, 12400, 760]);
    expect(await col("Datum;Menge\n05.01.2026;1.200\n19.01.2026;950\n25.02.2026;2.300\n", "menge")).toEqual([1200, 950, 2300]);
    const across = "Kunde;Jan 2026;Feb 2026;Mar 2026\nA;1.200;950;1.100\nB;800;1.300;700\nC;2.500;400;1.900\n";
    expect((await read(csv(across), "value")).sums["2026-01"]).toBe(4500);
  });
});

describe("total rows and names that look like them", () => {
  it("subtotals written as text or rounded are not counted twice", async () => {
    const text = await read(
      csv(
        "Customer;01.2026;02.2026;03.2026\nAcme;1 000,50;1 100,00;1 200,00\nBeta;2 000,50;2 100,00;2 200,00\nTotal North;3 001,00;3 200,00;3 400,00\nGamma;3 000,00;3 100,00;3 200,00\nDelta;4 000,00;4 100,00;4 200,00\nTotal South;7 000,00;7 200,00;7 400,00\n",
      ),
      "value",
    );
    expect(text.sums["2026-01"]).toBe(10001);
    const rounded = await read(
      sheet([
        ["Customer", "Jan 2026", "Feb 2026", "Mar 2026"],
        ["Acme", 1000.4, 1100, 1200],
        ["Beta", 2000.4, 2100, 2200],
        ["Total North", 3001, 3200, 3400],
        ["Gamma", 3000, 3100, 3200],
        ["Delta", 4000, 4100, 4200],
        ["Total South", 7000, 7200, 7400],
      ]),
      "value",
    );
    expect(rounded.sums["2026-01"]).toBe(10000.8);
  });

  it("a dated payment to “Total 4521 Paris” or “Total Tax Services” is a payment", async () => {
    const r = await read(
      csv(
        "date,description,amount\n2026-01-03,RENT,100\n2026-01-08,TOTAL 4521 PARIS,60\n2026-01-20,ACME,200\n2026-02-03,RENT,100\n2026-02-09,Total Tax Services,75\n",
      ),
      "amount",
    );
    expect(r.sums).toEqual({ "2026-01": 360, "2026-02": 175 });
  });

  it("an unpaid invoice of Total Energies is an invoice", async () => {
    const r = await read(
      csv(
        "customer,invoice date,paid date,amount\nAcme,2026-01-05,2026-01-15,100\nTotal Energies,2026-01-07,,5000\nBeta,2026-01-09,2026-01-19,200\nCara,2026-02-02,2026-02-12,70\n",
      ),
      "amount",
    );
    expect(Object.values(r.sums).reduce((a, b) => a + b, 0)).toBe(5370);
  });

  it("a Total label in the second column is seen", async () => {
    const r = await read(
      sheet([
        ["Region", "Customer", "Jan 2026", "Feb 2026", "Mar 2026"],
        ["North", "Acme", 100, 110, 120],
        ["North", "Beta", 200, 210, 220],
        ["North", "Total", 300, 320, 340],
        ["South", "Gamma", 50, 60, 70],
        ["South", "Delta", 10, 20, 30],
        ["South", "Total", 60, 80, 100],
      ]),
      "value",
    );
    expect(r.sums["2026-01"]).toBe(360);
  });

  it("a dated row under a region written once is a detail row, even when it equals the rows above", async () => {
    const rows: Row[] = [
      ["Region", "Date", "Amount"],
      ["North", "2026-01-05", 10],
      [null, "2026-02-05", 20],
      [null, "2026-03-05", 30],
      ["South", "2026-01-06", 7],
      [null, "2026-02-06", 9],
      [null, "2026-03-06", 4],
    ];
    expect((await read(sheet(rows), "amount")).sums).toEqual({ "2026-01": 17, "2026-02": 29, "2026-03": 34 });
  });

  it("parents with one child each are reported as possible subtotals", async () => {
    const r = await read(
      sheet([
        ["Контрагент", "Jan 2026", "Feb 2026", "Mar 2026"],
        ["ООО Ромашка", 300, 310, 320],
        ["Чай", 300, 310, 320],
        ["ООО Лютик", 70, 80, 90],
        ["Кофе", 70, 80, 90],
      ]),
      "value",
    );
    expect(r.checks).toContain("possible_subtotals");
  });

  it("a total label standing in the date column is a total", async () => {
    const r = await read(
      csv(
        "Date,Item,Qty,Price,Amount\n2026-01-05,a,10,5,50\n2026-01-09,b,10,7,70\nTotal January,,20,6,120\n2026-02-05,a,10,5,50\nTotal for February,,10,5,50\n",
      ),
      "amount",
    );
    expect(r.types[0]).toBe("date");
    expect(r.sums).toEqual({ "2026-01": 120, "2026-02": 50 });
  });

  it("a dated total with an average price is a total", async () => {
    const r = await read(
      csv(
        "Date,Region,Qty,Price,Amount\n2026-01-31,North,10,10,100\n2026-01-31,South,10,5,50\n2026-01-31,Total sales,20,7.5,150\n2026-02-28,North,10,10,100\n2026-02-28,South,20,5,100\n2026-02-28,Total sales,30,6.67,200\n",
      ),
      "amount",
    );
    expect(r.sums).toEqual({ "2026-01": 150, "2026-02": 200 });
  });

  it("a customer called Total Tax Services is a customer in a table without dates", async () => {
    const r = await read(
      sheet([
        ["Customer", "Jan 2026", "Feb 2026", "Mar 2026"],
        ["Acme", 100, 110, 120],
        ["Total Tax Services", 40, 50, 60],
        ["Beta", 200, 210, 220],
        ["Total", 340, 370, 400],
      ]),
      "value",
    );
    expect(r.sums["2026-01"]).toBe(340);
  });

  it("a unit cost column is not expected to add up", async () => {
    const { profileJob } = await import("../src/index.ts");
    const { Workspace } = await import("@agentic-analytics/store");
    const ws = await Workspace.open();
    const s = await profileJob(
      ws,
      await ingest([
        {
          name: "f.csv",
          bytes: new TextEncoder().encode("date,item,unit cost\n2026-01-05,a,10\n2026-01-06,b,20\n2026-01-07,c,30\n,Total,20\n"),
        },
      ]),
      { grain: "month", today: "2026-02-01" },
    );
    expect(s.issues.map((i) => i.kind)).not.toContain("total_mismatch");
    ws.close();
  });
});

describe("dates and headers", () => {
  it("a “Sales date” column of Excel day numbers is dates, not money", async () => {
    const r = await read(csv("Sales date,Customer,Amount\n46027,A,100\n46030,B,200\n46060,A,450\n"), "amount");
    expect(r.types[0]).toBe("date");
    expect(r.sums).toEqual({ "2026-01": 300, "2026-02": 450 });
  });

  it("reads a year stored as a number above the months", async () => {
    const r = await read(
      sheet(
        [
          ["Customer", 2026, null, null],
          [null, "Jan", "Feb", "Mar"],
          ["Acme", 100, 110, 120],
          ["Beta", 200, 210, 220],
          ["Cara", 50, 60, 70],
        ],
        [{ s: { r: 0, c: 1 }, e: { r: 0, c: 3 } }],
      ),
      "value",
    );
    expect(r.sums).toEqual({ "2026-01": 350, "2026-02": 380, "2026-03": 410 });
  });

  it("does not take the day a sheet was exported for the year of its months", async () => {
    const months: Row[] = [
      ["Customer", "Jan", "Feb", "Mar"],
      ["Acme", 100, 110, 120],
      ["Beta", 200, 210, 220],
      ["Cara", 50, 60, 70],
    ];
    const sums = (await read(sheet([["Exported 05.01.2027"], ...months]), "value")).sums;
    expect(Object.keys(sums).some((p) => p.startsWith("2027"))).toBe(false);
    // "As of" the end of the last month is what the sheet covers.
    const asOf = (await read(sheet([["Sales report as of 31.03.2026"], ...months]), "value")).sums;
    expect(asOf).toEqual({ "2026-01": 350, "2026-02": 380, "2026-03": 410 });
  });
});
