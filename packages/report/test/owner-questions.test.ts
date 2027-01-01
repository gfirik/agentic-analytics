// What the owner test of 2026-12-31 asked of a finished report (report-schema §6): where the largest falls went, which
// currency this is, and what happened to a file sent twice.
import type { Report } from "@agentic-analytics/schema";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { copiedFiles, LargestFalls } from "../src/overview.tsx";
import { buildCtx, reportPeriod } from "../src/render.tsx";
import { withoutRepeats } from "../src/sections.tsx";

const fact = (id: string, value: number) => ({
  id,
  label: id,
  value,
  unit: "currency",
  computation: { kind: "sql", sql: "" },
  citations: [],
});
const member = (name: string, change: string) => ({ name, before: "N1", after: "N1", change });

const falls = (titles: string[]) => {
  const report = {
    metrics: [],
    sources: [],
    summary: { bullets: [] },
    recommendations: [],
    context: [],
    data_quality: [],
    assumptions: [],
    findings: [],
    facts: [fact("N1", 1), fact("N2", -4_938_000), fact("N3", -8_128_000), fact("N4", 900_000)],
  } as unknown as Report;
  const overview = {
    metric_id: "revenue",
    period: "2026-12",
    base: "2026-11",
    by: [
      { dimension: "customer", column: "customer", members: [member("Baraka", "N2"), member("Green", "N4")] },
      { dimension: "product", column: "product", members: [member("Powder", "N3")] },
    ],
    call: [],
  } as unknown as NonNullable<Report["overview"]>;
  const findings = titles.map((title) => ({ title })) as unknown as Report["findings"];
  return renderToStaticMarkup(LargestFalls({ overview, findings, ctx: buildCtx(report) })).replace(/<[^>]+>/g, "");
};

describe("the months at the top", () => {
  const report = (from: string, series?: { period: string; fact: string }[]) =>
    ({
      summary: {},
      period: { from, to: "2026-12", grain: "month" },
      overview: { metric_id: "revenue" },
      scorecard: { rows: [{ metric_id: "revenue", series }] },
    }) as unknown as Report;
  it("are those of the sales, not of a price list from years before", () => {
    expect(reportPeriod(report("2021-09", [{ period: "2026-01", fact: "N1" }]))).toBe("Jan–Dec 2026");
    expect(reportPeriod(report("2026-02"))).toBe("Feb–Dec 2026");
  });
});

describe("the tiles", () => {
  const facts = new Map(
    [fact("A1", 10), fact("A2", 12), fact("B1", 10), fact("B2", 12), fact("C1", 5), fact("C2", 5), fact("D1", 5), fact("D2", 5)].map(
      (f) => [f.id, f],
    ),
  );
  const row = (metric_id: string, k: string) => ({
    metric_id,
    value: `${k}2`,
    series: [
      { period: "2026-11", fact: `${k}1` },
      { period: "2026-12", fact: `${k}2` },
    ],
  });
  it("show a number once when two metrics have the same value in every period, and keep two that never move", () => {
    const rows = [row("total_revenue", "B"), row("revenue", "A"), row("customers", "C"), row("shops", "D")] as unknown as Parameters<
      typeof withoutRepeats
    >[0];
    const ctx = { facts } as unknown as Parameters<typeof withoutRepeats>[2];
    expect(withoutRepeats(rows, "revenue", ctx).map((r) => r.metric_id)).toEqual(["revenue", "customers", "shops"]);
  });
});

describe("the largest falls under What changed", () => {
  it("names the largest customer and product fall that no finding tells", () => {
    expect(falls([])).toMatch(/^The largest falls in money, in Dec 2026: Powder \(.*8,128,000.*\) and Baraka \(.*4,938,000.*\)\./);
    expect(falls(["Revenue for “Baraka” fell in 2026-12"])).toMatch(/^The largest fall in money, in Dec 2026: Powder/);
    expect(falls(["Revenue for “Baraka” fell in 2026-12", "Revenue for “Powder” fell in 2026-12"])).toBe("");
  });
});

it("reads the names of the files that were sent twice", () => {
  const report = {
    data_quality: [
      { kind: "duplicate_file", description: "A file was uploaded twice (in “sales-2026-12.xlsx”)." },
      { kind: "duplicate_rows", description: "Rows repeat (in “other.xlsx”)." },
    ],
  } as unknown as Report;
  expect(copiedFiles(report)).toEqual(["sales-2026-12.xlsx"]);
});
