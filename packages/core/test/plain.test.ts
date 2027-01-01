// When the check page may be left out (interfaces §5): only for files that can be read in one way, and it can always be
// asked for afterwards.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelClient } from "@agentic-analytics/models";
import type { Embedder } from "@agentic-analytics/retrieval";
import { afterAll, describe, expect, it } from "vitest";
import { JobManager } from "../src/index.ts";

const root = mkdtempSync(join(tmpdir(), "aa-plain-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const called = () => {
  throw new Error("no model in this test");
};
const model = { generateObject: called, generateWithTools: called, embed: called } as unknown as ModelClient;
const embedder: Embedder = { id: "never", embed: called };

const HEAD = "Date,Customer,Product,Quantity,Price,Total";
const CUSTOMERS = ["Hill Store", "Lotus Shop", "Oak Market", "City Mart"];
const PRODUCTS = ["Tea", "Coffee", "Sugar"];
/** Twelve sales a month: customer, product and quantity go round; price 10, 20 or 30 by product. */
const lines = (m: number, price = 1) =>
  Array.from({ length: 12 }, (_, i) => {
    const [q, p] = [1 + ((i * 5 + m) % 7), 10 * (1 + (i % 3)) * price];
    return `2026-0${m}-${String(2 + i * 2).padStart(2, "0")},${CUSTOMERS[(i + m) % 4]},${PRODUCTS[i % 3]},${q},${p},${q * p}`;
  });
const csv = (rows: readonly string[], head = HEAD) => [head, ...rows].join("\n");
const plain = () => Object.fromEntries([1, 2, 3, 4, 5, 6].map((m) => [`sales-0${m}.csv`, csv(lines(m))]));

let n = 0;
async function run(files: Record<string, string>) {
  const manager = new JobManager({ root: join(root, String(n++)), model, deps: () => ({ model, embedder }) as never, pollMs: 10 });
  const list = Object.entries(files).map(([name, text]) => ({ name, bytes: new TextEncoder().encode(text) }));
  const { job_id } = await manager.create(list, { today: "2026-12-31", numbersOnly: true, autoConfirm: "when_plain" });
  return { manager, id: job_id, status: (await manager.wait(job_id)).status };
}

describe("files that can be read in only one way", () => {
  it("are not asked about, and the questions can still be opened from the finished report", async () => {
    const { manager, id, status } = await run(plain());
    expect(status).toBe("done");
    const first = await manager.report(id);
    expect(first.overview?.files).toHaveLength(6);

    await manager.reopen(id);
    expect((await manager.wait(id)).status).toBe("awaiting_confirmation");
    const { check } = await manager.metrics(id);
    expect(check?.amount?.label).toBe("Total");
    // Another column is the money this time.
    await manager.confirm(id, "version: 1\nroles:\n  - {table: t_u1, column: total, role: measure}\n");
    const { yaml } = await manager.metrics(id);
    await manager.confirm(id, yaml);
    expect((await manager.wait(id)).status).toBe("done");
    const again = await manager.report(id);
    expect(again.metrics.find((m) => m.id === "revenue")?.expression).toBe("quantity * price");
  }, 90_000);
});

describe("what is no doubt", () => {
  const all = [1, 2, 3, 4, 5, 6].flatMap((m) => lines(m));
  it("a cost and a profit named by their headers, and day-first dates that a day above twelve decides", async () => {
    const rows = all.map((l) => {
      const [date = "", ...rest] = l.split(",");
      return [date.split("-").reverse().join("."), ...rest, Number(rest[4]) * 0.6, Number(rest[4]) * 0.4].join(",");
    });
    expect((await run({ "sales.csv": csv(rows, `${HEAD},Cost amount,Profit`) })).status).toBe("done");
  }, 60_000);
});

describe("one doubt is enough to ask", () => {
  const all = [1, 2, 3, 4, 5, 6].flatMap((m) => lines(m));
  const cases: Record<string, Record<string, string>> = {
    "a copy of a month": { ...plain(), "sales copy.csv": csv(lines(3).reverse()) },
    "a column under another name": { ...plain(), "sales-05.csv": csv(lines(5), HEAD.replace("Total", "Amount")) },
    "a second column of money": {
      "sales.csv": csv(
        all.map((l) => `${l},${Number(l.split(",")[5]) * 1.12}`),
        `${HEAD},Total with VAT`,
      ),
    },
    "a sale without a date": { "sales.csv": csv(all.map((l, i) => (i === 7 ? l.replace(/^[^,]+/, "") : l))) },
    "dates that can be read two ways": {
      "sales.csv": csv(all.filter((l) => Number(l.slice(8, 10)) <= 12).map((l) => l.replace(/^(\d+)-(\d+)-(\d+)/, "$3/$2/$1"))),
    },
    "headers that say nothing": { "sales.csv": csv(all, "Date,F1,F2,F3,F4,F5") },
    "a total that is not quantity times price": {
      "sales.csv": csv(all.map((l, i) => (i % 4 ? l : l.replace(/\d+$/, (x) => String(Number(x) + 7))))),
    },
    "a purchases file beside the sales": { ...plain(), "purchases.csv": csv(lines(6, 2)) },
    "two currencies": {
      "sales.csv": csv(
        all.map((l, i) => `${l},${i % 9 ? "UZS" : "USD"}`),
        `${HEAD},Currency`,
      ),
    },
  };
  it.each(Object.keys(cases))(
    "%s",
    async (name) => {
      expect((await run(cases[name] as Record<string, string>)).status).toBe("awaiting_confirmation");
    },
    60_000,
  );
});

describe("one “add” answers only what was asked", () => {
  const cur = (rows: string[], sign: string) => csv(rows.map((l) => l.replace(/,([\d.]+)$/, (_, x) => `,${sign}${x}`)));
  const answer = async (manager: JobManager, id: string, body: object) => {
    await manager.confirm(id, JSON.stringify({ version: 1, same_columns: "add", ...body }));
    await manager.wait(id);
    return (await manager.metrics(id)).check;
  };
  const versionsOf = (check: Awaited<ReturnType<typeof answer>>, use: number) =>
    (check?.versions ?? []).map((v) => ({ files: v.files.map((f) => f.table_id), use: [v.files[use]?.table_id] }));

  it("a corrected file with a column of its own: which one is right is asked, and “add” alone is refused", async () => {
    const corrected = lines(3).map(
      (l, i) =>
        `${i ? l : l.replace(/^([^,]+),([^,]+),([^,]+),(\d+),(\d+),(\d+)$/, (_, d, c, p, q, r) => [d, c, p, Number(q) + 2, r, (Number(q) + 2) * Number(r)].join(","))},checked`,
    );
    const { manager, id, status } = await run({ ...plain(), "sales-03 corrected.csv": csv(corrected, `${HEAD},Note`) });
    expect(status).toBe("awaiting_confirmation");
    const { check } = await manager.metrics(id);
    expect(check?.may_not_add).toEqual(["different_columns", "versions"]);
    await expect(manager.confirm(id, JSON.stringify({ version: 1, same_columns: "add" }))).rejects.toThrow("which to use");
    // Which file is right settles that only: the column of its own is asked about next.
    const next = await answer(manager, id, { versions: versionsOf(check, 0) });
    expect(next?.versions).toBeUndefined();
    expect(next?.may_not_add).toEqual(["different_columns"]);
    const last = await answer(manager, id, {});
    expect(last?.may_not_add).toBeUndefined();
    expect(last?.files).toHaveLength(7);
  }, 90_000);

  it("dollars and euros are never one total, also when a corrected month is settled first", async () => {
    const files = Object.fromEntries([1, 2, 3, 4, 5, 6].map((m) => [`sales-0${m}.csv`, cur(lines(m), m > 4 ? "€" : "$")]));
    const { manager, id } = await run(files);
    const { check } = await manager.metrics(id);
    expect(check).toMatchObject({ may_not_add: ["currency"], can_add: false });
    await expect(manager.confirm(id, JSON.stringify({ version: 1, same_columns: "add" }))).rejects.toThrow("different currencies");
  }, 90_000);

  it("the answer about the files is asked again when the questions are opened again, and the old report waits", async () => {
    const files = {
      ...plain(),
      "shop two.csv": csv(
        lines(2).map((l) =>
          l
            .replace(/^(\S{10}),[^,]+/, "$1,Corner Shop")
            .replace(/,(\d+),(\d+),\d+$/, (_, q, p) => `,${Number(q) + 9},${p},${(Number(q) + 9) * Number(p)}`),
        ),
      ),
    };
    const { manager, id } = await run(files);
    await manager.confirm(id, JSON.stringify({ version: 1, same_columns: "separate" }));
    await manager.wait(id);
    await manager.confirm(id, (await manager.metrics(id)).yaml);
    expect((await manager.wait(id)).status).toBe("done");
    const [fact] = (await manager.report(id)).facts;
    await manager.explain(id, fact?.id ?? "");

    await manager.reopen(id);
    await manager.wait(id);
    const { check } = await manager.metrics(id);
    expect(check?.may_not_add).toEqual(["same_period"]);
    // The numbers of the old report can't be explained from data that is being read anew.
    await expect(manager.explain(id, fact?.id ?? "")).rejects.toThrow("no finished report");
    await answer(manager, id, {});
    await manager.confirm(id, (await manager.metrics(id)).yaml);
    expect((await manager.wait(id)).status).toBe("done");
    const said = (await manager.report(id)).assumptions.map((a) => a.text).join("\n");
    expect(said).toContain("were added together as one table, as you chose");
    expect(said).not.toContain("cover different months");
  }, 120_000);
});
