// One made-up year of sales in the layouts accounting programs save (fixtures/realistic.ts): whatever the layout, the
// report adds up to the same total, by code alone (ingestion spec §3.6, semantics §2.6).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelClient } from "@agentic-analytics/models";
import type { Embedder } from "@agentic-analytics/retrieval";
import { Workspace } from "@agentic-analytics/store";
import { afterAll, describe, expect, it } from "vitest";
import { realisticFiles, sales } from "../../../fixtures/realistic.ts";
import { buildConfirmView } from "../src/confirm.ts";
import { runJob } from "../src/index.ts";

const root = mkdtempSync(join(tmpdir(), "aa-realistic-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const called = () => {
  throw new Error("no model in this test");
};
const model = { generateObject: called, generateWithTools: called, embed: called } as unknown as ModelClient;
const embedder: Embedder = { id: "never", embed: called };

// Counted by hand from the generator's own list, and pinned: a change of the fixture must be seen here.
const TOTAL = 236_917_800;
const files = realisticFiles();

async function check(layout: string) {
  const dir = join(root, layout);
  const run = runJob(
    { dir, files: (files[layout] ?? []).map((f) => ({ ...f })), options: { today: "2026-12-31", numbersOnly: true, autoConfirm: false } },
    { model, embedder },
  );
  await expect(run).rejects.toMatchObject({ code: "AWAITING_CONFIRMATION" });
  const ws = await Workspace.open(join(dir, "job.duckdb"));
  try {
    return (await buildConfirmView(ws)).check;
  } finally {
    ws.close();
  }
}

it("the year the layouts are written from", () => {
  expect(sales().reduce((a, s) => a + s.amount, 0)).toBe(TOTAL);
  expect(sales()).toHaveLength(476);
});

describe("every layout adds up to the year's sales", () => {
  // What stands under the customer and the product; undefined where the report has none or its header says nothing.
  const cases: Record<string, readonly [customer: string | undefined, product: string | undefined]> = {
    "universal-report": ["Партнер", "Номенклатура"],
    "gross-profit-monthly": ["Контрагент", "Номенклатура"],
    "gross-profit-year": ["Контрагент", "Номенклатура"],
    "sales-by-document": ["Контрагент", "Номенклатура"],
    "sales-by-document-plain": ["Контрагент", "Номенклатура"],
    "document-list": ["Контрагент", undefined],
    "account-card": [undefined, undefined],
    "months-across": ["Контрагент", "Номенклатура"],
    "uzbek-list": ["Xaridor", "Tovar nomi"],
    "odd-headers": [undefined, undefined],
    "coded-headers": [undefined, undefined],
  };
  it.each(Object.entries(cases))(
    "%s",
    async (layout, [customer, product]) => {
      const c = await check(layout);
      expect(c?.amount?.total ?? c?.price_times_quantity_total).toBeCloseTo(TOTAL, 2);
      expect(c?.customer?.label).toBe(customer);
      expect(c?.product?.label).toBe(product);
    },
    60_000,
  );

  it("a turnover sheet is not a list of sales, and no total is shown for it", async () => {
    expect((await check("turnover-sheet"))?.amount).toBeUndefined();
  }, 60_000);
});
