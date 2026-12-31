// Files whose total could look right and be wrong: every one ends in the right figure, in a question, or in a sentence that
// says what was left out (ingestion spec §3.6, §6, §7a, §7b; interfaces §5).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelClient } from "@agentic-analytics/models";
import type { Embedder } from "@agentic-analytics/retrieval";
import { afterAll, describe, expect, it } from "vitest";
import { JobManager } from "../src/index.ts";

const root = mkdtempSync(join(tmpdir(), "aa-look-right-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const called = () => {
  throw new Error("no model in this test");
};
const model = { generateObject: called, generateWithTools: called, embed: called } as unknown as ModelClient;
const embedder: Embedder = { id: "never", embed: called };

const CUSTOMERS = ["Hill Store", "Lotus Shop", "Oak Market", "City Mart"];
const PRODUCTS = ["Tea", "Coffee", "Sugar"];
type Sale = { day: string; customer: string; product: string; q: number; p: number };
const month = (m: number): Sale[] =>
  Array.from({ length: 12 }, (_, i) => ({
    day: `2026-0${m}-${String(2 + i * 2).padStart(2, "0")}`,
    customer: CUSTOMERS[(i + m) % 4] as string,
    product: PRODUCTS[i % 3] as string,
    q: 1 + ((i * 5 + m) % 7),
    p: 10 * (1 + (i % 3)),
  }));
const ALL = [1, 2, 3, 4, 5, 6].flatMap(month);
const sum = (rows: readonly Sale[]) => rows.reduce((a, r) => a + r.q * r.p, 0);
const EN = "Date,Customer,Product,Quantity,Price,Total";
const RU = "Дата,Контрагент,Номенклатура,Количество,Цена,Сумма";
const csv = (rows: readonly Sale[], head = EN, more: (r: Sale, i: number) => string = () => "") =>
  [head, ...rows.map((r, i) => `${r.day},${r.customer},${r.product},${r.q},${r.p},${r.q * r.p}${more(r, i)}`)].join("\n");

let n = 0;
type Input = Record<string, string | Uint8Array>;
async function run(files: Input) {
  const manager = new JobManager({ root: join(root, String(n++)), model, deps: () => ({ model, embedder }) as never, pollMs: 10 });
  const list = Object.entries(files).map(([name, x]) => ({ name, bytes: typeof x === "string" ? new TextEncoder().encode(x) : x }));
  const { job_id: id } = await manager.create(list, { today: "2026-12-31", numbersOnly: true, autoConfirm: "when_plain" });
  const { status } = await manager.wait(id);
  const check = status === "awaiting_confirmation" ? (await manager.metrics(id)).check : undefined;
  /** Agrees with what the page shows, and reads the report. */
  const report = async () => {
    if (status === "awaiting_confirmation") {
      await manager.confirm(id, (await manager.metrics(id)).yaml);
      await manager.wait(id);
    }
    const r = await manager.report(id);
    const total = r.facts.find((f) => f.id === r.overview?.total)?.value;
    return { r, total, said: r.assumptions.map((a) => a.text).join("\n") };
  };
  return { status, check, report };
}

describe("headers in two languages", () => {
  it("are one list when every column names the same part of the sale", async () => {
    const { check, report } = await run({ "a.csv": csv(ALL.slice(0, 36)), "b.csv": csv(ALL.slice(36), RU) });
    expect(check?.files).toHaveLength(2);
    expect(check?.amount?.total).toBe(sum(ALL));
    const { total, said } = await report();
    expect(total).toBe(sum(ALL));
    expect(said).toContain("“Сумма” in “b.csv” was read as “Total”");
  }, 60_000);
});

describe("a file whose columns do not fit the others", () => {
  it("is named as not counted, on the page and in the report, and its month is not called one without sales", async () => {
    const april = month(4).map((r) => `${r.day},${r.customer},${r.q * r.p},x,y,z`);
    const files: Input = { "april.csv": ["When,Who,Amount,Note,Branch,Clerk", ...april].join("\n") };
    for (const m of [1, 2, 3, 5, 6]) files[`sales-0${m}.csv`] = csv(month(m));
    const { status, check, report } = await run(files);
    expect(status).toBe("awaiting_confirmation");
    expect(check?.not_counted?.map((f) => [f.file, f.rows, f.total])).toEqual([["april.csv", 12, sum(month(4))]]);
    const { r, total, said } = await report();
    expect(total).toBe(sum(ALL) - sum(month(4)));
    expect(r.overview?.not_counted).toEqual([{ file: "april.csv", first: "2026-04", last: "2026-04" }]);
    expect(r.overview?.gaps).toBeUndefined();
    expect(said).toContain("“april.csv” was not counted in any figure here");
  }, 60_000);
});

describe("a column that says the currency", () => {
  const some = (r: Sale, i: number, a: string, b: string) => `,${i % 4 ? a : b}${r ? "" : ""}`;
  const main = sum(ALL.filter((_, i) => i % 4));
  it.each([
    ["Total", "UZS", "USD"],
    ["Сумма", "UZS", "у.е."],
    ["Amount", "сум", "у.е."],
  ])(
    "%s in %s and %s is never one sum",
    async (header, a, b) => {
      const head = EN.replace("Total", header);
      const { status, check, report } = await run({ "sales.csv": csv(ALL, `${head},Currency`, (r, i) => some(r, i, a, b)) });
      expect(status).toBe("awaiting_confirmation");
      expect(check?.amount?.total).toBe(main);
      const { r, total } = await report();
      expect(total).toBe(main);
      expect(r.data_quality.map((q) => q.kind)).toContain("mixed_currency");
    },
    60_000,
  );
});

describe("a report of an accounting program with one group", () => {
  const text = (rows: (string | number)[][]) => rows.map((r) => r.join(";")).join("\n");
  const report = (m: string, k: number, total: boolean): (string | number)[][] => {
    const goods = [1, 2, 3, 4, 5].map((i) => [`Товар ${i}`, i * 4, i * 1000 * k]);
    return [
      [`Продажи за ${m} 2026 г.`],
      [],
      ["Номенклатура", "Количество", "Сумма"],
      ["Основной склад", 60, 15000 * k],
      ...goods,
      ...(total ? [["Итого", 60, 15000 * k]] : []),
    ];
  };
  it.each([
    ["with a printed total", true],
    ["without one", false],
  ])(
    "is counted once, %s",
    async (_, total) => {
      const files = Object.fromEntries(
        ["Январь", "Февраль", "Март"].map((m, i) => [`0${i + 1}.csv`, text(report(m, [2, 3, 1][i] ?? 1, total))]),
      );
      const { report: read } = await run(files);
      expect((await read()).total).toBe(15000 * 6);
    },
    60_000,
  );

  it("a quarter's report is not dated to its last month", async () => {
    const rows = report("Январь", 1, true);
    rows[0] = ["Продажи за Январь - Март 2026 г."];
    const { report: read } = await run({ "quarter.csv": text(rows) });
    expect((await read()).r.summary.no_numbers).toBeDefined();
  }, 60_000);
});

describe("one doubt more", () => {
  it("returned rows are asked about, and the page and the report show one total", async () => {
    const back = (i: number) => i % 9 === 4;
    const { status, check, report } = await run({ "sales.csv": csv(ALL, `${EN},Status`, (_, i) => (back(i) ? ",Cancelled" : ",Paid")) });
    expect(status).toBe("awaiting_confirmation");
    const kept = sum(ALL.filter((_, i) => !back(i)));
    expect(check).toMatchObject({ without_returns: true, amount: { total: kept } });
    expect(check?.files[0]?.total).toBe(kept);
    const { total, said } = await report();
    expect(total).toBe(kept);
    expect(said).toContain("marked as returned or cancelled are left out");
  }, 60_000);

  it("many sales without a customer are asked about, and no finding is about nobody", async () => {
    const rows = ALL.map((r, i) => (i % 5 < 2 ? { ...r, customer: "" } : r));
    const { status, report } = await run({ "sales.csv": csv(rows) });
    expect(status).toBe("awaiting_confirmation");
    const { r } = await report();
    expect(r.findings.map((f) => [f.title, ...f.claims.map((c) => c.text)].join()).join()).not.toMatch(/\(none\)|“null”/);
  }, 60_000);

  it("a corrected month without its last sale is asked about, not taken for a copy", async () => {
    const files: Input = { "sales-03 corrected.csv": csv(month(3).slice(0, -1)) };
    for (const m of [1, 2, 3]) files[`sales-0${m}.csv`] = csv(month(m));
    const { check } = await run(files);
    expect(check?.may_not_add).toEqual(["versions"]);
    expect(check?.versions?.[0]?.files.map((f) => f.total).sort()).toEqual([sum(month(3)), sum(month(3).slice(0, -1))].sort());
  }, 60_000);
});

describe("a finding's title", () => {
  it("names who its sentence is about", async () => {
    const { report } = await run({ "sales.csv": csv(ALL) });
    for (const f of (await report()).r.findings) {
      const who = /The share of (“[^”]*”)/.exec(f.claims[0]?.text ?? "")?.[1];
      if (who) expect(f.title).toContain(who);
    }
  }, 60_000);
});
