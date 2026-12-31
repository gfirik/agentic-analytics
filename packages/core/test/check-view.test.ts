// The plain questions of the confirm step (interfaces §5): what a person is shown, and what each answer does to the job.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelClient } from "@agentic-analytics/models";
import type { Embedder } from "@agentic-analytics/retrieval";
import type { ConfirmView } from "@agentic-analytics/schema";
import { Workspace } from "@agentic-analytics/store";
import { afterAll, describe, expect, it } from "vitest";
import { buildConfirmView, confirmJob } from "../src/confirm.ts";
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

const start = async (files: Record<string, string>, options: Partial<JobOptions> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "aa-check-"));
  dirs.push(dir);
  const list = Object.entries(files).map(([name, text]) => ({ name, bytes: new TextEncoder().encode(text) }));
  const run = () =>
    runJob(
      { dir, files: list, options: { today: "2026-07-01", numbersOnly: true, autoConfirm: false, ...options } },
      { model, embedder },
    ).catch((err: { code?: string }) => {
      if (err.code === "AWAITING_CONFIRMATION") return "waiting" as const;
      throw err;
    });
  return { dir, run, first: await run() };
};
const check = async (dir: string): Promise<NonNullable<ConfirmView["check"]>> => {
  const ws = await Workspace.open(join(dir, "job.duckdb"));
  try {
    const c = (await buildConfirmView(ws)).check;
    if (!c) throw new Error("no check");
    return c;
  } finally {
    ws.close();
  }
};

const months = ["01", "02", "03", "04", "05", "06"];
const row = (m: string, c: string, p: string, a: number) => `2026-${m}-05,${c},${p},${a}`;
const HEAD = "date,customer,product,amount";
const sales = [HEAD, ...months.flatMap((m, i) => [row(m, "City Mart", "Tea", 100 + i), row(m, "Hill Store", "Coffee", 200)])].join("\n");
const TOTAL = months.reduce((s, _, i) => s + 300 + i, 0);

describe("what a person is shown", () => {
  it("names the money column with its total, the buyer and the goods with examples, and the file's rows and dates", async () => {
    const { dir, first } = await start({ "sales.csv": sales });
    expect(first).toBe("waiting");
    const c = await check(dir);
    expect(c.files).toEqual([{ file: "sales.csv", rows: 12, first: "2026-01-05", last: "2026-06-05", total: TOTAL }]);
    expect(c.amount).toMatchObject({ column: "amount", label: "amount", total: TOTAL });
    expect(c.customer?.examples).toEqual(expect.arrayContaining(["City Mart", "Hill Store"]));
    expect(c.product?.examples).toEqual(expect.arrayContaining(["Tea", "Coffee"]));
    expect(c.date?.column).toBe("date");
    expect(c.price_times_quantity).toBe(false);
    expect(c).toMatchObject({ currency_in_file: false });
    expect(c.currency).toBeUndefined();
  }, 60_000);

  it("says which rows are in another currency and not counted", async () => {
    // 6 rows of 100 dollars; euros in two of the months: 40 + 50 = 90.
    const usd = months.map((m) => `2026-${m}-05,City Mart,Tea,100,USD`);
    const csv = ["date,customer,product,amount,currency", ...usd, "2026-02-06,Hill Store,Tea,40,EUR", "2026-03-06,Hill Store,Tea,50,EUR"];
    const { dir, run } = await start({ "sales.csv": csv.join("\n") });
    const c = await check(dir);
    expect(c).toMatchObject({ currency: "USD", currency_in_file: true, other_currencies: [{ code: "EUR", rows: 2, total: 90 }] });
    expect(c.amount?.total).toBe(600);
    const ws = await Workspace.open(join(dir, "job.duckdb"));
    const yaml = (await buildConfirmView(ws)).yaml;
    ws.close();
    await confirmJob(dir, yaml);
    const done = await run();
    if (done === "waiting") throw new Error("the job did not go on");
    expect(done.report.data_quality.find((q) => q.kind === "mixed_currency")?.description).toMatch(
      /Only those in USD are counted; those in EUR are left out, because nothing is converted/,
    );
  }, 60_000);

  it("a currency answered here is the currency of the report", async () => {
    const { dir, run } = await start({ "sales.csv": sales });
    expect(await confirmJob(dir, "version: 1\ncurrency: uzs\n")).toMatchObject({ resume: false, redrafted: true });
    expect((await check(dir)).currency).toBe("UZS");
    const ws = await Workspace.open(join(dir, "job.duckdb"));
    const yaml = (await buildConfirmView(ws)).yaml;
    ws.close();
    await confirmJob(dir, yaml);
    const done = await run();
    if (done === "waiting") throw new Error("the job did not go on");
    expect(done.report.facts.find((f) => f.label === "revenue_2026-05")).toMatchObject({ currency: "UZS" });
  }, 60_000);
});

describe("files with the same columns that may not add up", () => {
  const again = { "sales.csv": sales, "sales-old.csv": sales.replace(",100\n", ",101\n") };

  it("asks before measuring anything, showing each file with its own total", async () => {
    const { dir, first } = await start(again);
    expect(first).toBe("waiting");
    const c = await check(dir);
    expect(c).toMatchObject({ may_not_add: ["versions"], can_add: true });
    expect(c.versions?.[0]?.files.map((f) => f.total)).toEqual(expect.arrayContaining([TOTAL, TOTAL + 1]));
    expect(c.files.map((f) => [f.file, f.total])).toEqual(
      expect.arrayContaining([
        ["sales.csv", TOTAL],
        ["sales-old.csv", TOTAL + 1],
      ]),
    );
  }, 60_000);

  it("both files, when the person says so, are read again as one table, and the three questions are asked about it", async () => {
    const { dir, run } = await start(again);
    await expect(confirmJob(dir, "version: 1\nsame_columns: add\n")).rejects.toThrow("which to use");
    const answer = "version: 1\nsame_columns: add\nversions: [{files: [T1, T2], use: [T1, T2]}]\n";
    expect(await confirmJob(dir, answer)).toMatchObject({ resume: true });
    expect(await run()).toBe("waiting");
    const c = await check(dir);
    expect(c.may_not_add).toBeUndefined();
    expect(c.files).toHaveLength(2);
    expect(c.amount?.total).toBe(TOTAL * 2 + 1);
  }, 60_000);

  it("“separate” measures one file and never the sum", async () => {
    const { dir, run } = await start(again);
    await confirmJob(dir, "version: 1\nsame_columns: separate\n");
    expect(await run()).toBe("waiting");
    const c = await check(dir);
    expect(c.may_not_add).toBeUndefined();
    expect(c.files).toHaveLength(1);
  }, 60_000);

  it("offers no “add” when a column is a number in one file and words in another, and refuses it", async () => {
    const words = sales.replace(/,(\d+)$/gm, ",$1,note").replace("amount\n", "amount,extra\n");
    const numbers = sales.replace(/,(\d+)$/gm, ",$1,7").replace("amount\n", "amount,extra\n");
    const { dir, first } = await start({ "a.csv": words, "b.csv": numbers.replaceAll("2026-", "2025-") });
    expect(first).toBe("waiting");
    expect(await check(dir)).toMatchObject({ may_not_add: ["different_types"], can_add: false });
    await expect(confirmJob(dir, "version: 1\nsame_columns: add\n")).rejects.toThrow("can't be added");
  }, 60_000);

  it("refuses the answer when no file waits for it", async () => {
    const { dir } = await start({ "sales.csv": sales });
    await expect(confirmJob(dir, "version: 1\nsame_columns: add\n")).rejects.toThrow("no files wait");
  }, 60_000);
});
