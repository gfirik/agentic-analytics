// The runner on small hand-built files: a one-off spike, a dimension with more than 20 members, decompositions shared by
// every finding on one change, year-over-year, and the points behind each chart.
import { ingest } from "@agentic-analytics/ingest";
import { loadCatalog } from "@agentic-analytics/metrics";
import { profileJob } from "@agentic-analytics/profile";
import type { MetricDef } from "@agentic-analytics/schema";
import { Workspace } from "@agentic-analytics/store";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConcentrationFacts } from "../src/concentration-facts.ts";
import { FactBook } from "../src/factbook.ts";
import { type AnalysisResult, analyzeJob, type StoredInsight } from "../src/runner.ts";
import { shiftPeriod } from "../src/windows.ts";

const open: Workspace[] = [];
afterAll(() => {
  for (const ws of open) ws.close();
});

/** Rows are [month index from `start`, member, amount]; revenue is split by `who`. */
async function run(rows: [number, string, number][], months: number, start = "2025-01") {
  const month = (i: number) => shiftPeriod(start, "month", i);
  const csv = ["date,who,amount", ...rows.map(([m, who, v]) => `${month(m)}-10,${who},${v}`)].join("\n");
  const ws = await Workspace.open();
  open.push(ws);
  const files = await ingest([{ name: "orders.csv", bytes: new TextEncoder().encode(csv) }]);
  const summary = await profileJob(ws, files, { today: `${month(months)}-01` });
  const table = summary.tables[0]?.name as string;
  const revenue = { id: "revenue", label: "Revenue", type: "sum", table, expression: "amount", unit: "currency" };
  const defs = [{ ...revenue, dimensions: ["who"], status: "assumed" }] as MetricDef[];
  const catalog = await loadCatalog(ws);
  const result = await analyzeJob(ws, defs, catalog, { from: start, to: month(months - 1) });
  return { ws, defs, catalog, table, result };
}
const value = (r: AnalysisResult, id: string | undefined) => r.facts.find((f) => f.id === id)?.value ?? Number.NaN;
const whole = (r: AnalysisResult) => r.insights.filter((i) => !i.member);
const contributionOf = (r: AnalysisResult, i: StoredInsight) =>
  r.decompositions.find((d) => d.insight === i.id && d.method === "contribution.v1");

describe("a one-off spike", () => {
  // A: 6000, 6100, 6000, 6120, 6000, 6000, 6100; B: 4000 every month; C: one order of 9000 in June.
  const a = [6000, 6100, 6000, 6120, 6000, 6000, 6100];
  const rows: [number, string, number][] = [
    ...a.flatMap((v, m): [number, string, number][] => [
      [m, "A", v],
      [m, "B", 4000],
    ]),
    [5, "C", 9000],
  ];
  let r: AnalysisResult;
  beforeAll(async () => {
    ({ result: r } = await run(rows, 7, "2026-01"));
  }, 60_000);

  it("leads with the spike, not with the month after it", () => {
    const lead = r.insights.find((i) => i.id === r.top[0]);
    expect(lead?.period).toBe("2026-06");
    expect(whole(r).filter((i) => i.period === "2026-07" && i.template !== "concentration.v1" && i.template !== "trend.v1")).toEqual([]);
    expect(r.insights.some((i) => i.member?.value === "C" && i.period === "2026-07")).toBe(false);
    expect(r.openQuestions.some((q) => q.includes("2026-07") && q.includes("one-off"))).toBe(true);
  });

  it("the spike names its driver", () => {
    const june = whole(r).find((i) => i.template === "anomaly.v1" && i.period === "2026-06") as StoredInsight;
    const d = contributionOf(r, june);
    expect(value(r, d?.facts["change:C"])).toBe(9000);
    expect(value(r, d?.facts.total)).toBe(9000); // 19,000 − 10,000
    expect(value(r, june.facts.change_pct)).toBeCloseTo(90, 9);
  });
});

describe("a dimension with more than 20 members", () => {
  // 30 products at 1000 for seven months; P01 is 2500 and drops to 200 in the last.
  const rows: [number, string, number][] = [];
  for (let m = 0; m < 7; m++)
    for (let p = 1; p <= 30; p++) rows.push([m, `P${String(p).padStart(2, "0")}`, p === 1 ? (m === 6 ? 200 : 2500) : 1000]);
  let job: Awaited<ReturnType<typeof run>>;
  beforeAll(async () => {
    job = await run(rows, 7);
  }, 60_000);

  it("still reports the member that collapsed", () => {
    const members = job.result.insights.filter((i) => i.member);
    expect(members.filter((i) => i.template === "period_change.v1").map((i) => i.member?.value)).toEqual(["P01"]);
  });

  it("every finding on the same change carries the same split", () => {
    const r = job.result;
    const events = whole(r).filter(
      (i) => ["period_change.v1", "anomaly.v1", "trend_break.v1"].includes(i.template) && i.period === "2025-07",
    );
    expect(events.length).toBeGreaterThanOrEqual(2);
    const totals = events.map((i) => contributionOf(r, i)?.facts.total);
    expect(totals.every((t) => t === totals[0] && value(r, t) === -2300)).toBe(true);
  });

  it("each finding carries its own series' points, oldest first", () => {
    const r = job.result;
    const member = r.insights.find((i) => i.member?.value === "P01") as StoredInsight;
    expect(member.history?.map((h) => h.period)).toEqual(Array.from({ length: 7 }, (_, m) => `2025-0${m + 1}`));
    expect(member.history?.map((h) => value(r, h.fact))).toEqual([2500, 2500, 2500, 2500, 2500, 2500, 200]);
    for (const i of r.insights.filter((x) => r.top.includes(x.id))) expect(i.history?.length).toBe(7);
  });

  it("records chart points only for the findings EXPLAIN can draw", () => {
    const r = job.result;
    expect(r.insights.length).toBeGreaterThan(r.top.length);
    expect(
      r.insights
        .filter((i) => i.history)
        .map((i) => i.id)
        .sort(),
    ).toEqual([...r.top].sort());
  });

  it("the scorecard row carries the points its mean reads", () => {
    const r = job.result;
    const row = r.scorecard?.rows[0];
    const mean = r.facts.find((f) => f.id === row?.materiality_inputs?.mean);
    expect(row?.series?.map((p) => p.fact)).toEqual(mean?.computation.inputs);
    expect(row?.series?.at(-1)?.period).toBe("2025-07");
  });

  it("a statistic cites each source row once, also when the metric reads its table twice", async () => {
    const { ws, defs, catalog, table } = job;
    const base = { type: "sum", table, unit: "currency", status: "assumed" };
    const all = [
      ...defs,
      { ...base, id: "double", label: "Double", expression: "amount * 2" },
      { id: "net", label: "Net", type: "derived", expression: "double - revenue", unit: "currency", status: "assumed" },
    ] as MetricDef[];
    const book = new FactBook(ws, all, catalog, "month", new Map(), new Set(), 10_000);
    const stats = new ConcentrationFacts(ws, book, all, catalog, "month", () => "who");
    await stats.resolve({
      kind: "stat",
      metric: "net",
      dimension: "who",
      part: "hhi",
      from: "2025-07",
      to: "2025-07",
      suffix: "2025-07",
    });
    const cited = book.facts[0]?.citations.flatMap((c) => (c.rows ?? []).map((row) => `${c.source_id}:${row}`)) ?? [];
    expect(cited.length).toBe(30);
    expect(new Set(cited).size).toBe(cited.length);
  });
});

describe("year over year, and two baselines for one month", () => {
  // Stores A and B, 500 each, 2025-01 … 2026-02; A was 600 in 2025-02 and is 900 in 2026-02.
  const rows: [number, string, number][] = [];
  for (let m = 0; m < 14; m++) rows.push([m, "A", m === 1 ? 600 : m === 13 ? 900 : 500], [m, "B", 500]);
  let r: AnalysisResult;
  beforeAll(async () => {
    ({ result: r } = await run(rows, 14));
  }, 60_000);

  it("the anomaly states the change against the same month last year", () => {
    const spike = whole(r).find((i) => i.template === "anomaly.v1" && i.period === "2026-02") as StoredInsight;
    expect(value(r, spike.facts.yoy_change)).toBe(300); // 1,400 − 1,100
    expect(value(r, spike.facts.yoy_change_pct)).toBeCloseTo(27.272727, 5);
    const latest = whole(r).find((i) => i.template === "period_change.v1") as StoredInsight;
    expect(latest.facts.yoy_change).toBeUndefined();
  });

  it("each baseline keeps its own split", () => {
    for (const [template, total] of [
      ["anomaly.v1", 400],
      ["period_change.v1", 300],
    ] as const) {
      const i = whole(r).find((x) => x.template === template && x.period === "2026-02") as StoredInsight;
      const d = contributionOf(r, i);
      expect(value(r, d?.facts.total), template).toBe(total);
      expect(value(r, d?.facts["change:A"]), template).toBe(total);
    }
  });
});
