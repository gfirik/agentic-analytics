// The same sales in two files, a header that changed, one customer written in several ways (ingestion spec §7a, §7b):
// every sale is counted once, nothing goes missing, and the report says what was done.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelClient } from "@agentic-analytics/models";
import type { Embedder } from "@agentic-analytics/retrieval";
import { checkReportIntegrity, type VersionChoice } from "@agentic-analytics/schema";
import { afterAll, describe, expect, it } from "vitest";
import { type JobOptions, runJob } from "../src/index.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const called = () => {
  throw new Error("no model in this test");
};
const model = { generateObject: called, generateWithTools: called, embed: called } as unknown as ModelClient;
const embedder: Embedder = { id: "never", embed: called };

async function report(files: Record<string, string>, options: Partial<JobOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "aa-repeated-"));
  dirs.push(dir);
  const list = Object.entries(files).map(([name, text]) => ({ name, bytes: new TextEncoder().encode(text) }));
  const { report: r } = await runJob(
    { dir, files: list, options: { today: "2026-12-31", currency: "USD", numbersOnly: true, ...options } },
    { model, embedder },
  );
  expect(checkReportIntegrity(r)).toEqual([]);
  return r;
}
type Report = Awaited<ReturnType<typeof report>>;

// Six months, eight sales a month: customer c buys 2 + (m + c + k) % 3 units at 10 × (c + 1).
const CUSTOMERS = ["Hill Store", "Lotus Shop", "Oak Market", "City Mart"];
const HEAD = "Date,Customer,Product,Quantity,Price,Total";
type Sale = readonly [day: string, customer: string, quantity: number, price: number];
const sales = (m: number): Sale[] =>
  CUSTOMERS.flatMap((customer, c) =>
    [5, 20].map((d, k): Sale => [`2026-0${m}-${String(d + c).padStart(2, "0")}`, customer, 2 + ((m + c + k) % 3), 10 * (c + 1)]),
  );
const csv = (rows: readonly Sale[], head = HEAD) => [head, ...rows.map(([d, c, q, p]) => `${d},${c},Tea,${q},${p},${q * p}`)].join("\n");
const sum = (rows: readonly Sale[]) => rows.reduce((a, [, , q, p]) => a + q * p, 0);
const monthly = () => Object.fromEntries([1, 2, 3, 4, 5, 6].map((m) => [`sales-0${m}.csv`, csv(sales(m))]));
const TRUTH = Object.fromEntries([1, 2, 3, 4, 5, 6].map((m) => [`2026-0${m}`, sum(sales(m))]));

const revenue = (r: Report) =>
  Object.fromEntries(
    (r.scorecard?.rows.find((x) => x.metric_id === "revenue")?.series ?? []).map((s) => [
      s.period,
      r.facts.find((f) => f.id === s.fact)?.value,
    ]),
  );
const said = (r: Report) => r.assumptions.map((a) => a.text).join("\n");

describe("the same sales in two files are counted once", () => {
  it("a copy saved under another name", async () => {
    const r = await report({ ...monthly(), "June final.csv": csv([...sales(6)].reverse()) });
    expect(revenue(r)).toEqual(TRUTH);
    expect(said(r)).toMatch(
      /Everything in “(?:June final|sales-06)\.csv” is in “(?:June final|sales-06)\.csv” too, so it was counted once\./,
    );
  }, 60_000);

  it("two exports that overlap by a month", async () => {
    const of = (...months: number[]) => csv(months.flatMap(sales));
    const r = await report({ "first half.csv": of(1, 2, 3, 4), "second half.csv": of(4, 5, 6) });
    expect(revenue(r)).toEqual(TRUTH);
    expect(said(r)).toContain("The sales from 2026-04-05 to 2026-04-23 are the same in");
  }, 60_000);

  it("two exports that meet in the middle of a month, with days in common and days of their own", async () => {
    const all = [1, 2, 3, 4, 5, 6].flatMap(sales);
    const r = await report({
      "a.csv": csv(all.filter(([d]) => d <= "2026-04-21")),
      "b.csv": csv(all.filter(([d]) => d >= "2026-04-06")),
    });
    expect(revenue(r)).toEqual(TRUTH);
  }, 60_000);
});

describe("a corrected file next to the old one", () => {
  // One sale of March was 2 units more.
  const corrected = sales(3).map((s, i): Sale => (i === 0 ? [s[0], s[1], s[2] + 2, s[3]] : s));
  const files = () => ({ ...monthly(), "sales-03 corrected.csv": csv(corrected) });

  it("is asked about, never added on top", async () => {
    for (const options of [{}, { sameColumns: "add" as const }]) {
      const r = await report(files(), options);
      expect(r.summary.no_numbers).toBe("files_not_added");
      expect(r.open_questions.map((q) => q.question).join()).toContain("as if a file had been corrected");
    }
  }, 60_000);

  // Files are read in name order: "sales-03 corrected.csv" and "sales-03.csv" are the third and the fourth.
  const answer = (...use: string[]): Partial<JobOptions> => ({
    sameColumns: "add",
    versions: [{ files: ["T3", "T4"], use }] as VersionChoice[],
  });

  it("the chosen one is used and the other left out, and the report says so", async () => {
    const r = await report(Object.fromEntries(Object.entries(files()).sort(([a], [b]) => a.localeCompare(b, "en"))), answer("T3"));
    const other = await report(Object.fromEntries(Object.entries(files()).sort(([a], [b]) => a.localeCompare(b, "en"))), answer("T4"));
    expect([revenue(r)["2026-03"], revenue(other)["2026-03"]].sort()).toEqual([sum(sales(3)), sum(corrected)].sort());
    expect({ ...revenue(r), "2026-03": 0 }).toEqual({ ...TRUTH, "2026-03": 0 });
    expect(said(r)).toContain("as you chose");
  }, 60_000);

  it("both are added when the person says they are different sales", async () => {
    const r = await report(Object.fromEntries(Object.entries(files()).sort(([a], [b]) => a.localeCompare(b, "en"))), answer("T3", "T4"));
    expect(revenue(r)["2026-03"]).toBe(sum(sales(3)) + sum(corrected));
  }, 60_000);
});

describe("small differences between files", () => {
  it("a header that changed for a month is read as the others call it", async () => {
    const r = await report({ ...monthly(), "sales-05.csv": csv(sales(5), "Date,Customer,Product,Quantity,Price,Amount") });
    expect(revenue(r)).toEqual(TRUTH);
    expect(said(r)).toContain("The column “Amount” in “sales-05.csv” was read as “Total”");
  }, 60_000);

  it("a planned amount in its place is not", async () => {
    const r = await report({ ...monthly(), "sales-05.csv": csv(sales(5), "Date,Customer,Product,Quantity,Price,Plan amount") });
    expect(said(r)).not.toContain("was read as");
  }, 60_000);

  it("one customer written in several ways is one, and the cited cells stay as the file has them", async () => {
    const ways = ["Hill Store", "HILL STORE", "Hill  Store", "Hill Store LLC", "“Hill Store”", "hill store"];
    const files = Object.fromEntries(
      [1, 2, 3, 4, 5, 6].map((m) => [
        `sales-0${m}.csv`,
        csv(sales(m).map(([d, c, q, p]) => [d, c === "Hill Store" ? (ways[m - 1] ?? c) : c, q, p])),
      ]),
    );
    const r = await report(files);
    expect(revenue(r)).toEqual(TRUTH);
    const customers = r.scorecard?.rows.find((x) => /customers/.test(x.metric_id));
    expect(r.facts.find((f) => f.id === customers?.value)?.value).toBe(4);
    expect(said(r)).toContain("were counted as one customer");
    const cells = (r.evidence ?? []).flatMap((e) => (e.kind === "table" ? e.rows.flatMap((x) => x.cells) : []));
    expect(cells).toContain("HILL STORE");
  }, 60_000);

  it("two legal forms may be two companies", async () => {
    const files = Object.fromEntries(
      [1, 2, 3, 4, 5, 6].map((m) => [
        `sales-0${m}.csv`,
        csv(sales(m).map(([d, c, q, p]) => [d, c === "Hill Store" ? "ООО Ромашка" : c === "Lotus Shop" ? "ИП Ромашка" : c, q, p])),
      ]),
    );
    expect(said(await report(files))).not.toContain("counted as one");
  }, 60_000);
});
