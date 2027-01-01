// Names and titles long enough to make a pattern take minutes (security §5): cut or left alone.
import { expect, it } from "vitest";
import { mergeSpellings } from "../src/align.ts";
import { titleMonth } from "../src/date-parts.ts";

it("a long title and names of thousands of commas are settled at once", () => {
  const at = performance.now();
  expect(titleMonth(["a".repeat(200_000)])).toBeUndefined();
  const rows = Array.from({ length: 8 }, (_, i) => ({ row: i + 2, is_total: false, values: [`${i}${",".repeat(200_000)}x`] }));
  const table = { id: "t", rows, columns: [{ name: "customer", label: "Customer", type: "text" }] };
  mergeSpellings([table as unknown as Parameters<typeof mergeSpellings>[0][number]]);
  expect(performance.now() - at).toBeLessThan(2_000);
});
