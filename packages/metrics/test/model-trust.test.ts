// What a model may not make up (metric-layer §2): a currency nobody stated, and orders in a file without an order number.
import { FakeModel } from "@agentic-analytics/models/testing";
import { describe, expect, it } from "vitest";
import { draftMetrics } from "../src/index.ts";
import { profiledTable } from "./pack-fixture.ts";

const rows = Array.from({ length: 24 }, (_, i) => `2026-0${1 + (i % 6)}-05,Shop ${i % 4},${100 + i}`);
const file = () => profiledTable("Date,Customer,Amount", rows, { date: "transaction_date", customer: "customer", amount: "amount" });
const revenue = {
  id: "sales",
  label: "Sales",
  type: "sum",
  table: "t_t1",
  expression: "amount",
  time: "date",
  unit: "currency",
  currency: "USD",
};
const orders = { id: "n_orders", label: "Number of Orders", type: "count", table: "t_t1", time: "date", unit: "count" };
const aov = {
  id: "avg_value",
  label: "Average value",
  type: "ratio",
  numerator: { metric: "sales" },
  denominator: { metric: "n_orders" },
  unit: "currency",
};
const draft = async (metrics: readonly unknown[]) => {
  const { summary, catalog } = await file();
  const model = new FakeModel([{ role: "extractor", match: "<DATA>", object: { metrics } }]);
  return (await draftMetrics(summary, catalog, { model })).validation;
};

describe("a model's draft", () => {
  it("does not give the amounts a currency the file does not state", async () => {
    const v = await draft([revenue]);
    expect(v.accepted.filter((d) => d.unit === "currency").map((d) => d.currency)).toEqual(expect.arrayContaining(["XXX"]));
    expect(v.accepted.some((d) => d.currency === "USD")).toBe(false);
  });

  it("does not count rows as orders, nor build an average on them", async () => {
    const v = await draft([revenue, orders, aov]);
    expect(v.accepted.map((d) => d.id)).not.toContain("n_orders");
    expect(v.accepted.map((d) => d.id)).not.toContain("avg_value");
    expect(v.rejected.find((x) => x.id === "n_orders")?.reasons.join()).toContain("no order number");
  });
});
