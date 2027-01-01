// Columns whose headers say nothing, named with a model's help (semantics §2.6): what the model is shown, what code
// throws away, and that a person is always asked.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeModel } from "@agentic-analytics/models/testing";
import { afterAll, describe, expect, it } from "vitest";
import { JobManager } from "../src/index.ts";

const root = mkdtempSync(join(tmpdir(), "aa-columns-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const CUSTOMERS = ["Hill Store", "Lotus Shop", "Oak Market", "City Mart"];
const PRODUCTS = ["Green tea", "Coffee", "Sugar"];
/** F1 date, F2 customer, F3 product, F4 quantity, F5 price, F6 amount. */
const csv = (head: string, buyers: readonly string[] = CUSTOMERS) =>
  [
    head,
    ...[1, 2, 3, 4, 5, 6].flatMap((m) =>
      Array.from({ length: 12 }, (_, i) => {
        const [q, p] = [1 + ((i * 5 + m) % 7), 10 * (1 + (i % 3))];
        return `2026-0${m}-${String(2 + i * 2).padStart(2, "0")},${buyers[(i + m) % 4]},${PRODUCTS[i % 3]},${q},${p},${q * p}`;
      }),
    ),
  ].join("\n");

type Answer = Record<"customer" | "product" | "quantity" | "unit_price", number | null>;
let n = 0;
async function read(head: string, answer?: Answer, autoConfirm: true | "when_plain" = "when_plain", buyers?: readonly string[]) {
  const model = new FakeModel(answer ? [{ role: "extractor", match: "<columns>", object: answer }] : []);
  const manager = new JobManager({
    root: join(root, String(n++)),
    model: model as never,
    deps: () => ({ model, embedder: { id: "never", embed: () => Promise.reject(new Error("no embedding")) } }) as never,
    pollMs: 10,
  });
  const files = [{ name: "secret-company.csv", bytes: new TextEncoder().encode(csv(head, buyers)) }];
  const { job_id } = await manager.create(files, { today: "2026-12-31", autoConfirm });
  const { status } = await manager.wait(job_id);
  const asked = model.calls.map((c) => JSON.stringify(c)).filter((c) => c.includes("<columns>"));
  return { status, asked, view: await manager.metrics(job_id) };
}
const roles = (v: Awaited<ReturnType<typeof read>>["view"]) => Object.fromEntries(v.roles.map((r) => [r.label, r.role]));

describe("headers that say nothing", () => {
  it("are read with one small question, and the person is asked with the guess marked", async () => {
    const { status, asked, view } = await read("F1,F2,F3,F4,F5,F6", { customer: 1, product: 2, quantity: 3, unit_price: 4 });
    expect(status).toBe("awaiting_confirmation");
    expect(asked).toHaveLength(1);
    expect(view.check?.customer).toMatchObject({ label: "F2", suggested: true });
    expect(view.check?.product).toMatchObject({ label: "F3", suggested: true });
    // Nothing of the file but its headers and the shape of three values.
    for (const secret of ["Hill", "Lotus", "Coffee", "2026-0", "secret-company"]) expect(asked[0]).not.toContain(secret);
    expect(asked[0]).toContain("text-1 (");
  }, 60_000);

  it("are put the right way round when the model takes the products for the customers and the customers are companies", async () => {
    const swapped = { customer: 2, product: 1, quantity: 3, unit_price: 4 };
    const { view, asked } = await read("F1,F2,F3,F4,F5,F6", swapped, "when_plain", [
      "ООО Лотос",
      "Сити Март ООО",
      "ИП Каримов А.",
      "Ромашка",
    ]);
    expect(view.check?.customer).toMatchObject({ label: "F2", suggested: true });
    expect(view.check?.product).toMatchObject({ label: "F3", suggested: true });
    expect(asked[0]).not.toContain("ООО");
  }, 60_000);

  it("keep what the code read, whatever the model answers", async () => {
    // The date for the customer, the amount for the price, a column that is not there.
    const { view } = await read("F1,F2,F3,F4,F5,F6", { customer: 0, product: 99, quantity: 5, unit_price: 5 });
    expect(view.check?.amount?.label).toBe("F6");
    expect(view.check?.date?.label).toBe("F1");
    expect(view.check?.customer).toBeUndefined();
    expect(view.check?.product).toBeUndefined();
  }, 60_000);

  it("are not guessed when nobody will be asked", async () => {
    const { asked, view } = await read("F1,F2,F3,F4,F5,F6", { customer: 2, product: 1, quantity: 3, unit_price: 4 }, true);
    expect(asked).toHaveLength(0);
    expect(roles(view)).not.toMatchObject({ F3: "customer" });
  }, 60_000);

  it("are left to the person when the model does not answer", async () => {
    const { status, view } = await read("F1,F2,F3,F4,F5,F6");
    expect(status).toBe("awaiting_confirmation");
    expect(view.check?.customer).toBeUndefined();
  }, 60_000);
});

it("a file the code can read is never sent to the model for its columns", async () => {
  const { asked, view } = await read("Date,Customer,Product,Quantity,Price,Total");
  expect(asked).toHaveLength(0);
  expect(roles(view)).toMatchObject({ Customer: "customer", Product: "product" });
}, 60_000);
