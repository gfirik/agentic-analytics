// The overview of one period (analysis-library §12a): with nothing to compare, the members that brought the most.
import { describe, expect, it } from "vitest";
import { largest } from "../src/overview.ts";
import type { Series } from "../src/types.ts";

const series = (name: string | null, value: number) =>
  ({ member: { dimension: "customer", value: name }, points: [{ period: "2026-01", value }] }) as unknown as Series;

describe("largest", () => {
  it("lists the largest first, by name when equal, without the unnamed and those with nothing", () => {
    const got = largest([series("B", 50), series("A", 50), series("C", 80), series(null, 900), series("D", 0), series(" ", 70)], "2026-01");
    expect(got.map((s) => s.member?.value)).toEqual(["C", "A", "B"]);
  });
});
