// The same days in two files (ingestion spec §7a), on tables as large as a shop's real exports: counted once, and in
// reasonable time.
import type { NormalizedTable } from "@agentic-analytics/store";
import { expect, it } from "vitest";
import { overlaps } from "../src/overlaps.ts";
import type { Candidate } from "../src/same-columns.ts";

const ROWS = 150_000;
/** `ROWS` sales a month: the sale's number in its month times 1, so two exports of a month hold the same sales. */
function file(id: string, months: readonly string[]): Candidate {
  const rows = months.flatMap((m) =>
    Array.from({ length: ROWS }, (_, i) => ({
      row: i + 2,
      is_total: false,
      period: m,
      values: [`${m}-${String((i % 28) + 1).padStart(2, "0")}`, i + 1],
    })),
  );
  const columns = [{ name: "date" }, { name: "amount" }];
  return { table: { id, columns, rows } as unknown as NormalizedTable, profile: { date_column: "date" } } as unknown as Candidate;
}

it("leaves a repeated month out of one of two large files", () => {
  const got = overlaps([file("T1", ["2026-01", "2026-02"]), file("T2", ["2026-02", "2026-03"])], "amount");
  expect(got).toEqual({ skips: [{ table_id: "T2", in: "T1", from: "2026-02-01", to: "2026-02-28" }], versions: [], unlike: false });
}, 60_000);
