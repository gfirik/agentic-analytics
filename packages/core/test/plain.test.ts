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
