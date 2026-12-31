// A column that says each row's currency (ingestion spec §6): it is the amounts' currency, and two currencies are never added.
import { ingest } from "@agentic-analytics/ingest";
import { describe, expect, it } from "vitest";
import { normalizeTable } from "../src/normalize.ts";

async function normalized(rows: readonly string[], head = "Дата,Клиент,Сумма,Валюта") {
  const res = await ingest([{ name: "sales.csv", bytes: new TextEncoder().encode([head, ...rows].join("\n")) }]);
  const t = res.tables[0];
  if (!t) throw new Error("no table");
  return normalizeTable(t);
}
const amounts = (r: Awaited<ReturnType<typeof normalized>>) => {
  const i = r.table.columns.findIndex((c) => c.label === "Сумма");
  return { column: r.table.columns[i], values: r.table.rows.map((x) => x.values[i]) };
};

describe("a currency column", () => {
  it("gives the amounts their currency, as a code or as people write it", async () => {
    for (const [written, code] of [
      ["UZS", "UZS"],
      ["сум", "UZS"],
      ["usd", "USD"],
    ]) {
      const r = await normalized([1, 2, 3, 4].map((d) => `2026-01-0${d},Hill,${d}000,${written}`));
      expect(amounts(r).column).toMatchObject({ type: "currency", currency: code });
      expect(r.issues).toEqual([]);
    }
  });

  it("keeps only the most common currency in the column, and says what is left out", async () => {
    const r = await normalized([
      "2026-01-01,Hill,1000,UZS",
      "2026-01-02,Oak,2000,UZS",
      "2026-01-03,Oak,30,USD",
      "2026-01-04,Hill,3000,UZS",
      "2026-01-05,Hill,20.5,USD",
    ]);
    expect(amounts(r).column?.currency).toBe("UZS");
    expect(amounts(r).values).toEqual([1000, 2000, null, 3000, null]);
    const issue = r.issues.find((x) => x.kind === "mixed_currency");
    // 30 + 20.5
    expect(issue?.details).toMatchObject({ counted: "UZS", left_out: { USD: { rows: 2, total: 50.5 } } });
    expect(issue?.message).toContain("2 rows in USD, 50.5 in all");
  });

  it("says nothing when its values are not currencies", async () => {
    const r = await normalized([1, 2, 3, 4].map((d) => `2026-01-0${d},Hill,${d}000,yes`));
    expect(amounts(r).column?.currency).toBeUndefined();
  });
});
