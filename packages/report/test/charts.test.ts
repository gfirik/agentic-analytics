import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Fact, type Report, validateReport } from "@agentic-analytics/schema";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it } from "vitest";
import { linePath, periodIndex, runs, scale } from "../src/charts/geometry.ts";
import { formatPeriodLabel, formatShort, formatValue, grainWord } from "../src/format.ts";
import { renderReportHtml } from "../src/index.ts";
import { plainLabel } from "../src/labels.ts";

const fixture = (): Report => {
  const res = validateReport(
    JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "schema", "test", "fixtures", "report.coffee-roaster.json"), "utf8")),
  );
  if (!res.ok) throw new Error(JSON.stringify(res.issues));
  return res.report;
};

const windows: Window[] = [];
afterEach(async () => {
  for (const w of windows.splice(0)) await w.happyDOM.close();
});
async function open(r: Report) {
  const window = new Window({
    settings: { enableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true },
  });
  windows.push(window);
  window.document.write(renderReportHtml(r));
  await window.happyDOM.waitUntilComplete();
  return window.document;
}

/** The fixture with a monthly revenue series of its own on the first finding, whose first claim compares two of them. */
function withSeries(periods: readonly string[], values: readonly number[]): Report {
  const r = fixture();
  const f = r.findings[0];
  const base = r.facts.find((x) => x.computation.kind === "sql" && x.unit === "currency");
  if (!f || !base) throw new Error("fixture changed");
  const facts: Fact[] = periods.map((p, i) => ({ ...base, id: `N${9000 + i}`, label: `revenue_${p}`, value: values[i] ?? 0 }));
  r.facts.push(...facts);
  f.series = periods.map((period, i) => ({ period, fact: `N${9000 + i}` }));
  const n = periods.length;
  f.claims[0] = {
    text: `Revenue went from {{N${9000 + n - 2}}} to {{N${9000 + n - 1}}}.`,
    facts: [`N${9000 + n - 2}`, `N${9000 + n - 1}`],
    citations: [],
    verified: true,
  };
  return r;
}
const months = (from: number, n: number) =>
  Array.from({ length: n }, (_, i) => `${2025 + Math.floor((from + i) / 12)}-${String(((from + i) % 12) + 1).padStart(2, "0")}`);

describe("geometry", () => {
  it("puts periods on a calendar axis at every grain", () => {
    expect((periodIndex("2026-01") ?? 0) - (periodIndex("2025-12") ?? 0)).toBe(1);
    expect((periodIndex("2026-Q1") ?? 0) - (periodIndex("2025-Q4") ?? 0)).toBe(1);
    // 2026 has 53 ISO weeks, 2025 has 52.
    expect((periodIndex("2026-W01") ?? 0) - (periodIndex("2025-W52") ?? 0)).toBe(1);
    expect((periodIndex("2027-W01") ?? 0) - (periodIndex("2026-W53") ?? 0)).toBe(1);
    expect((periodIndex("2026-03-01") ?? 0) - (periodIndex("2026-02-28") ?? 0)).toBe(1);
    expect(periodIndex("ttm")).toBeUndefined();
  });

  it("breaks the line at a missing month, but not in a series that is quarterly throughout", () => {
    const at = (ps: string[]) => ps.map((p) => ({ at: periodIndex(p) ?? 0, value: 1 }));
    expect(runs(at(["2026-01", "2026-02", "2026-03", "2026-05", "2026-06"])).map((r) => r.length)).toEqual([3, 2]);
    expect(runs(at(["2025-03", "2025-06", "2025-09", "2025-12"])).map((r) => r.length)).toEqual([4]);
  });

  it("maps values linearly and centres a flat series", () => {
    const y = scale(100, 200, 90, 10);
    expect([y(100), y(150), y(200)]).toEqual([90, 50, 10]);
    expect(scale(5, 5, 90, 10)(5)).toBe(50);
    const spots = [100, 150, 200].map((value, at) => ({ at, value }));
    expect(linePath(spots, (at) => at * 10, y)).toBe("M0.0 90.0L10.0 50.0L20.0 10.0");
  });
});

describe("a finding's trend chart", () => {
  it("has one clickable point per fact, marks the compared pair and lists the same numbers", async () => {
    const doc = await open(withSeries(months(0, 6), [100, 110, 120, 130, 140, 90]));
    const chart = doc.querySelector("#F1 .chart");
    expect([...(chart?.querySelectorAll(".pt") ?? [])].map((p) => p.getAttribute("data-fact"))).toEqual([
      "N9000",
      "N9001",
      "N9002",
      "N9003",
      "N9004",
      "N9005",
    ]);
    expect(chart?.querySelectorAll(".dot.mk").length).toBe(2);
    expect([...(chart?.querySelectorAll("tbody th") ?? [])].map((x) => x.textContent)).toEqual([
      "Jun 2025",
      "May 2025",
      "Apr 2025",
      "Mar 2025",
      "Feb 2025",
      "Jan 2025",
    ]);
    // Fewer than 13 months: nothing to compare with a year earlier.
    expect(chart?.querySelector(".ago")).toBeNull();
  });

  it("every number written on the chart is one of its facts", async () => {
    const values = [100, 110, 120, 130, 140, 90];
    const doc = await open(withSeries(months(0, 6), values));
    const shown = [...doc.querySelectorAll("#F1 .chart svg text")]
      .map((t) => t.textContent ?? "")
      .filter((t) => !/[A-Z][a-z]{2} \d{4}/.test(t));
    expect(shown.length).toBeGreaterThan(0);
    for (const t of shown) expect(values.map((v) => formatValue(v, "currency"))).toContain(t);
  });

  it("draws the same months a year earlier once three of them exist, and names both values in the tooltip", async () => {
    const doc = await open(
      withSeries(
        months(0, 15),
        Array.from({ length: 15 }, (_, i) => 100 + i),
      ),
    );
    const chart = doc.querySelector("#F1 .chart");
    expect(chart?.querySelectorAll("path.ago").length).toBe(1);
    const last = [...(chart?.querySelectorAll(".pt") ?? [])].at(-1);
    // Mar 2026 is the 15th month (114); Mar 2025 the 3rd (102).
    expect(last?.getAttribute("data-tip")).toMatch(/^Mar 2026: 114.* · a year earlier: 102/);
  });

  it("clicking a point opens that fact, not the text under the pointer", async () => {
    const doc = await open(withSeries(months(0, 6), [100, 110, 120, 130, 140, 90]));
    const Win = (doc.defaultView as unknown as Window).MouseEvent;
    doc.querySelector('#F1 .pt[data-fact="N9002"] rect')?.dispatchEvent(new Win("click", { bubbles: true }));
    expect(doc.querySelector("#aa-fact-panel .fp-value")?.textContent).toContain("120");
    expect(doc.querySelector("#aa-fact-panel .fp-label")?.textContent).toBe("Revenue, Mar 2025");
  });

  it("is left out when the series is too short, and a member's name can't become markup", async () => {
    const short = await open(withSeries(months(0, 2), [1, 2]));
    expect(short.querySelector("#F1 .chart")).toBeNull();
    const r = withSeries(months(0, 4), [1, 2, 3, 4]);
    for (const f of r.facts) if (f.id.startsWith("N900")) f.label = `revenue[customer=<img src=x onerror=alert(1)>]_${f.label.slice(8)}`;
    expect(renderReportHtml(r)).not.toContain("<img");
  });
});

describe("driver bars", () => {
  it("draws the part the drivers leave out without giving it a number", async () => {
    const r = fixture();
    const f = r.findings.find((x) => x.drivers?.length);
    const total = r.facts.find((x) => x.unit === "currency");
    if (!f?.drivers || !total) throw new Error("fixture changed");
    r.facts.push({ ...total, id: "N9100", value: -100, label: "total" }, { ...total, id: "N9101", value: -60, label: "a" });
    f.drivers = [{ ...f.drivers[0], label: "“a”", fact: "N9101", share_of_change: f.drivers[0]?.share_of_change ?? "" }];
    f.drivers_total = "N9100";
    const doc = await open(r);
    const rows = [...doc.querySelectorAll(`#${f.id} .drivers tbody tr`)];
    expect(rows.map((x) => x.querySelector("i")?.getAttribute("style"))).toEqual(["width:50.0%", "width:33.3%"]);
    expect(rows[1]?.textContent).toBe("Everything elsethe rest of the total");
  });
});

describe("wording", () => {
  it("never shows a value that isn't zero as zero", () => {
    expect(formatValue(1.2e-13, "ratio")).toBe("<0.0001");
    expect(formatValue(0, "ratio")).toBe("0.00");
    expect(formatValue(-0.0065, "percent")).toBe("−0.0065%");
    expect(formatValue(1e-13, "percent")).toBe("0.0%");
    expect(formatValue(0.004, "other")).toBe("0.004");
  });

  it("shortens only large numbers, and names periods and grains", () => {
    expect(formatShort({ value: 62_600_000_000, unit: "currency" })).toBe("62.6B");
    expect(formatShort({ value: -44_100, unit: "currency" })).toBe("−44,100");
    expect(["2026-03", "2026-Q1", "2026-W07", "2026-03-05", "2026"].map(formatPeriodLabel)).toEqual([
      "Mar 2026",
      "Q1 2026",
      "week 7 of 2026",
      "2026-03-05",
      "2026",
    ]);
    expect(["day", "month"].map(grainWord)).toEqual(["daily", "monthly"]);
  });

  it("says what a fact is in plain words, and leaves an unknown label readable", () => {
    const name = (label: string) => plainLabel({ label }, (id) => ({ revenue: "Revenue", aov: "AOV" })[id] ?? id);
    expect(name("revenue_2026-04")).toBe("Revenue, Apr 2026");
    expect(name("revenue[customer=A, B]_2026-04")).toBe("Revenue for A, B, Apr 2026");
    expect(name("I5 trend_break.v1 revenue 2026-04:change_pct")).toBe("Change in revenue, Apr 2026");
    expect(name("I8 period_change.v1 revenue|customer=Green 2026-06:change")).toBe("Change in revenue for Green, Jun 2026");
    expect(name("contribution.v1 revenue 2026-04 by channel:share:wholesale")).toBe(
      "Share of the change in revenue from wholesale, Apr 2026",
    );
    expect(name("scorecard.aov.yoy_pct_2026-04")).toBe("Change from a year earlier in AOV, Apr 2026");
    expect(name("scenario impact.v1:recover_share:param_low")).toBe("low case");
    expect(name("something_else entirely")).toBe("something else entirely");
  });
});

describe("the page's own protection", () => {
  it("allows only its own script and loads nothing", async () => {
    const html = renderReportHtml(fixture());
    const { createHash } = await import("node:crypto");
    const script = html.slice(html.lastIndexOf("<script>") + 8, html.lastIndexOf("</script>"));
    expect(html).toContain(`script-src 'sha256-${createHash("sha256").update(script).digest("base64")}'`);
    expect(html).toContain("default-src 'none'");
  });

  it("a report with no findings and no numbers has no empty sections", () => {
    const r = fixture();
    const html = renderReportHtml({
      ...r,
      findings: [],
      recommendations: [],
      metrics: [],
      facts: [],
      verification: { ...r.verification, numbers_checked: 0, numbers_mismatched: 0 },
    });
    for (const id of ["findings", "recs", "metrics"]) expect(html).not.toContain(`id="${id}"`);
    expect(html).not.toContain("0/0 numbers verified");
  });
});
