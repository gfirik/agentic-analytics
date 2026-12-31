// Several files with the same columns (ingestion spec §7a): added together only when nothing says they should not be,
// and never measured as if one of them were everything.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelClient } from "@agentic-analytics/models";
import type { Embedder } from "@agentic-analytics/retrieval";
import { checkReportIntegrity } from "@agentic-analytics/schema";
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
  const dir = mkdtempSync(join(tmpdir(), "aa-monthly-"));
  dirs.push(dir);
  const list = Object.entries(files).map(([name, text]) => ({ name, bytes: new TextEncoder().encode(text) }));
  const out = await runJob(
    { dir, files: list, options: { today: "2026-07-01", currency: "USD", numbersOnly: true, ...options } },
    { model, embedder },
  );
  return out.report;
}
type Report = Awaited<ReturnType<typeof report>>;

const CUSTOMERS = ["Hill Store", "Lotus Shop", "Oak Market", "City Mart"];
const MONTHS = ["01", "02", "03", "04", "05", "06"];
const amount = (m: number, c: number, day: number) => (c === 3 && m >= 4 ? 5 : 100 + c * 10 + ((m * 7 + day * 3 + c) % 9));
const DAYS = [3, 11, 19, 28];
const lines = (m: number, scale = 1) =>
  DAYS.flatMap((d) => CUSTOMERS.map((c, i) => `2026-${MONTHS[m]}-${String(d).padStart(2, "0")},${c},Tea,${amount(m, i, d) * scale}`));
const HEAD = "date,customer,product,amount";
const month = (m: number) => [HEAD, ...lines(m)].join("\n");
const monthly = () => Object.fromEntries(MONTHS.map((mm, m) => [`sales-2026-${mm}.csv`, month(m)]));
const total = (m: number) => DAYS.reduce((s, d) => s + CUSTOMERS.reduce((t, _, i) => t + amount(m, i, d), 0), 0);

const revenue = (r: Report) =>
  Object.fromEntries(
    r.facts.flatMap((f) => {
      const p = /^revenue_(\d{4}-\d{2})$/.exec(f.label)?.[1];
      return p ? [[p, f.value]] : [];
    }),
  );
const said = (r: Report) => [...r.assumptions.map((a) => a.text), ...r.open_questions.map((q) => q.question)].join("\n");
const nothingMeasured = (r: Report) => {
  expect(r.summary.no_numbers).toBe("files_not_added");
  expect(r.findings).toEqual([]);
  expect(r.metrics).toEqual([]);
};

describe("a sales file for every month", () => {
  it("is measured as one table, and each number still cites the file it came from", async () => {
    const r = await report(monthly());
    expect(checkReportIntegrity(r)).toEqual([]);
    expect(r.verification.numbers_mismatched).toBe(0);
    expect(r.period).toMatchObject({ from: "2026-01", to: "2026-06" });
    expect(r.findings[0]?.title).toMatch(/Revenue.*fell in 2026-05/);
    const got = revenue(r);
    expect(got["2026-04"]).toBe(total(3));
    expect(got["2026-05"]).toBe(total(4));
    const may = r.facts.find((f) => f.label === "revenue_2026-05");
    const cited = may?.citations.map((c) => r.sources.find((s) => s.id === c.source_id)?.file);
    expect(cited).toEqual(["sales-2026-05.csv"]);
    expect(said(r)).toMatch(/added together/i);
    expect(said(r)).toContain("sales-2026-01.csv");
    expect(said(r)).not.toMatch(/measured without/);
  }, 60_000);

  it("gives the same numbers as the same rows in one file", async () => {
    const one = await report({ "sales.csv": [HEAD, ...MONTHS.flatMap((_, m) => lines(m))].join("\n") });
    const many = await report(monthly());
    expect(revenue(many)).toEqual(revenue(one));
    expect(many.findings.map((f) => f.title)).toEqual(one.findings.map((f) => f.title));
  }, 60_000);

  it("works with the columns in another order in one of them", async () => {
    const swapped = [
      "customer,date,amount,product",
      ...lines(2)
        .map((l) => l.split(","))
        .map(([d, c, p, a]) => `${c},${d},${a},${p}`),
    ];
    const r = await report({ ...monthly(), "sales-2026-03.csv": swapped.join("\n") });
    expect(revenue(r)).toEqual(revenue(await report(monthly())));
  }, 60_000);
});

describe("files that may not be parts of one whole are never added, and no one of them is measured as everything", () => {
  it("the same month in two files with other sales in each, as from two shops", async () => {
    const other = lines(5).map((l) => l.replace(/\d+$/, (n) => String(Number(n) + 37)));
    const r = await report({ ...monthly(), "sales second shop.csv": [HEAD, ...other].join("\n") });
    nothingMeasured(r);
    expect(said(r)).toMatch(/same month/i);
  }, 60_000);

  it("month-end running totals", async () => {
    const soFar = (m: number, c: number) => Array.from({ length: m + 1 }, (_, k) => 100 + ((k * 5 + c) % 7)).reduce((a, b) => a + b);
    const files = Object.fromEntries(
      MONTHS.map((mm, m) => [`totals-${mm}.csv`, [HEAD, ...CUSTOMERS.map((c, i) => `2026-${mm}-28,${c},Tea,${soFar(m, i)}`)].join("\n")]),
    );
    const r = await report(files);
    nothingMeasured(r);
    expect(said(r)).toMatch(/running total/i);
  }, 60_000);

  it("one file in thousands", async () => {
    const r = await report({ ...monthly(), "sales-2026-03.csv": [HEAD, ...lines(2, 1000)].join("\n") });
    nothingMeasured(r);
    expect(said(r)).toMatch(/size/i);
  }, 60_000);

  it("a month with another set of columns", async () => {
    const r = await report({
      ...monthly(),
      "sales-2026-06.csv": [`${HEAD},discount`, ...lines(5).map((l) => `${l},0.5`)].join("\n"),
    });
    nothingMeasured(r);
    expect(said(r)).toMatch(/some of them have a column the others do not/);
  }, 60_000);

  it("the person's answer settles it: add them", async () => {
    const r = await report(
      { ...monthly(), "sales-2026-06.csv": [`${HEAD},discount`, ...lines(5).map((l) => `${l},0.5`)].join("\n") },
      { sameColumns: "add" },
    );
    expect(checkReportIntegrity(r)).toEqual([]);
    expect(revenue(r)["2026-05"]).toBe(total(4));
  }, 60_000);

  it("the person's answer settles it: they are separate, and the report says which one it measured", async () => {
    const r = await report(monthly(), { sameColumns: "separate" });
    expect(r.summary.no_numbers).toBeUndefined();
    expect(said(r)).toMatch(/measured without/);
  }, 60_000);
});

it("a plan or a purchases file with the same columns is not part of the sales", async () => {
  const r = await report({
    ...monthly(),
    "purchases-2025.csv": [HEAD, ...lines(1).map((l) => l.replace("2026-02", "2025-12"))].join("\n"),
  });
  expect(revenue(r)["2026-05"]).toBe(total(4));
  expect(r.assumptions.find((a) => /added together/.test(a.text))?.text).not.toContain("purchases");
}, 60_000);

it("the report opens with where revenue started and stands, and names the customer who stopped buying", async () => {
  const rows = MONTHS.flatMap((_, m) => lines(m).filter((l) => !(m >= 3 && l.includes("City Mart"))));
  const r = await report({ "sales.csv": [HEAD, ...rows].join("\n") });
  const quiet = r.findings.slice(0, 3).find((f) => f.title === "“City Mart” has bought nothing since 2026-03");
  expect(quiet?.claims[0]?.text).toMatch(/It spent \{\{N\d+\}\} in 2026-03 and \{\{N\d+\}\} from 2026-04 on\./);
  expect(r.verification.numbers_mismatched).toBe(0);
}, 60_000);
