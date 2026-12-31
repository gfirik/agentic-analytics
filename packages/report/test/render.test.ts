import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Report, validateReport } from "@agentic-analytics/schema";
import { Window } from "happy-dom";
import { afterEach, describe, expect, it } from "vitest";
import { plainPeriods } from "../src/format.ts";
import { formatValue, renderReportHtml, reportSummaryText } from "../src/index.ts";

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

/** Loads the rendered HTML in happy-dom with its inline script running, like a browser opened offline. */
async function open(html: string) {
  const window = new Window({
    settings: { enableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true },
  });
  windows.push(window);
  window.document.write(html);
  await window.happyDOM.waitUntilComplete();
  return window.document;
}

describe("formatValue", () => {
  it("formats facts for reading without changing them", () => {
    expect(formatValue(-17.913832199546487, "percent")).toBe("−17.9%");
    expect(formatValue(107.59493670886076, "percent")).toBe("108%");
    expect(formatValue(44100, "currency")).toBe("44,100");
    expect(formatValue(-8500, "currency")).toBe("−8,500");
    expect(formatValue(3995.5, "currency")).toBe("3,995.50");
  });
});

describe("renderReportHtml", () => {
  const html = renderReportHtml(fixture());

  it("is one self-contained offline file", () => {
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).not.toMatch(/\s(?:src|href)="https?:/i);
    expect(html).not.toMatch(/<link\b|@import|url\(\s*["']?https?:/i);
    expect(html).toContain("<style>");
  });

  it("substitutes every placeholder with a formatted, clickable number", () => {
    expect(html).not.toContain("{{N");
    for (const shown of ["−17.9%", "108%", "1.2%", "3.4%", "44,100", "36,200", "−8,500", "814"]) expect(html).toContain(shown);
  });

  it("opens with the answer, says periods as a reader does, and keeps the source column shut until a source is asked for", async () => {
    const doc = await open(html);
    const prose = [...doc.querySelectorAll("header p, .finding p, .finding h3")].map((e) => e.textContent).join(" ");
    expect(prose).toMatch(/Jan–Jun 2026, from sales-2026.xlsx/);
    expect(prose).not.toMatch(/\b2026-0\d\b/);
    const side = doc.querySelector("#aa-evidence");
    expect(side?.hasAttribute("hidden")).toBe(true);
    (doc.querySelector(".finding .cite") as unknown as HTMLElement).click();
    expect(side?.hasAttribute("hidden")).toBe(false);
  });

  it("a name in quotation marks is data and stays as written", () => {
    expect(plainPeriods("Revenue for “Lot 2026-03” fell in 2026-04 and 2026-Q2, not in sales-2026-05.xlsx")).toBe(
      "Revenue for “Lot 2026-03” fell in Apr 2026 and Q2 2026, not in sales-2026-05.xlsx",
    );
  });

  it('states declines as magnitudes, never "fell −…"', async () => {
    const doc = await open(html);
    const headline = doc.querySelector("h1")?.textContent ?? "";
    expect(headline).toContain("Revenue fell 17.9% in April");
    expect(doc.body.textContent).not.toMatch(/fell\s*[−-]/);
  });

  it("every citation in the report lights up its evidence", async () => {
    const doc = await open(html);
    const cites = [...doc.querySelectorAll(".cite")];
    expect(cites.length).toBeGreaterThanOrEqual(15);
    for (const cite of cites) {
      (cite as unknown as HTMLElement).click();
      const source = cite.getAttribute("data-source");
      const box = doc.querySelector(`.ev[data-source="${source}"]`);
      const label = cite.textContent ?? "";
      expect(box?.hasAttribute("hidden"), label).toBe(false);
      for (const r of (cite.getAttribute("data-rows") ?? "").split(",").filter(Boolean)) {
        expect(box?.querySelector(`tr[data-row="${r}"]`)?.classList.contains("hl"), `${label} row ${r}`).toBe(true);
      }
      for (const c of (cite.getAttribute("data-cells") ?? "").split(",").filter(Boolean)) {
        expect(box?.querySelector(`td[data-cell="${c}"]`)?.classList.contains("hl"), `${label} cell ${c}`).toBe(true);
      }
      if (cite.getAttribute("data-q")) expect(box?.querySelector("mark.hl"), label).not.toBeNull();
      (cite as unknown as HTMLElement).click(); // toggle off
    }
  });

  it("orders sections as the spec requires", () => {
    const order = ["dq", "findings", "recs", "oq", "assumptions", "metrics", "sources", "verification"].map((id) =>
      html.indexOf(`id="${id}"`),
    );
    expect(order.every((pos) => pos > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html.indexOf('class="headline"')).toBeLessThan(order[0] ?? 0);
  });

  it("marks web sources External and shows the high-severity data-quality banner", async () => {
    const doc = await open(html);
    const web = [...doc.querySelectorAll(".cite")].find((b) => b.getAttribute("data-source") === "S5");
    expect(web?.querySelector(".ext")?.textContent).toBe("External");
    expect(doc.querySelector("section.banner h2")?.textContent).toBe("Check your data first");
  });

  it("clicking a table citation highlights the cited rows and cells; clicking again clears", async () => {
    const doc = await open(html);
    const cite = [...doc.querySelectorAll(".cite")].find(
      (b) => b.getAttribute("data-rows") === "4,5" && b.getAttribute("data-cells") === "B4,B5",
    );
    expect(cite).toBeDefined();
    (cite as unknown as HTMLElement).click();
    const box = doc.querySelector('.ev[data-source="S1"]');
    expect(box?.hasAttribute("hidden")).toBe(false);
    expect([...doc.querySelectorAll("tr.hl")].map((r) => r.getAttribute("data-row"))).toEqual(["4", "5"]);
    expect([...doc.querySelectorAll("td.hl")].map((c) => c.getAttribute("data-cell"))).toEqual(["B4", "B5"]);
    expect(cite?.getAttribute("aria-pressed")).toBe("true");
    (cite as unknown as HTMLElement).click();
    expect(doc.querySelectorAll(".hl").length).toBe(0);
  });

  it("clicking a document citation highlights the quoted passage", async () => {
    const doc = await open(html);
    const cite = [...doc.querySelectorAll(".cite")].find((b) => b.getAttribute("data-source") === "S3");
    (cite as unknown as HTMLElement).click();
    const marked = doc.querySelector('.ev[data-source="S3"] mark.hl');
    expect(marked?.textContent).toBe("After the new price list we are pausing our standing order while we compare suppliers.");
  });

  it("clicking a number explains its computation; Escape closes it", async () => {
    const doc = await open(html);
    const num = doc.querySelector('.num[data-fact="N3"]') as unknown as HTMLElement;
    num.click();
    const panel = doc.getElementById("aa-fact-panel");
    expect(panel?.hasAttribute("hidden")).toBe(false);
    const text = panel?.textContent ?? "";
    expect(text).toContain("revenue_change_2026-04_vs_2026-03");
    expect(text).toContain("function delta");
    expect(text).toContain("(N2) = 36,200");
    const sqlNum = doc.querySelector('.num[data-fact="N1"]') as unknown as HTMLElement;
    sqlNum.click();
    expect(panel?.querySelector(".sql")?.textContent).toContain("FROM t_monthly");
    expect(panel?.querySelector(".cite")?.textContent).toContain("sales-2026.xlsx · Monthly r4");
    const win = doc.defaultView as unknown as Window;
    doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" }));
    expect(panel?.hasAttribute("hidden")).toBe(true);
  });

  it("escapes report text and never lets it become markup", () => {
    const r = fixture();
    if (r.findings[0]) r.findings[0].confidence_reasons = ["<img src=x onerror=alert(1)>"];
    if (r.metrics[0]) r.metrics[0].plain = "</script><script>alert(1)</script>";
    const out = renderReportHtml(r);
    expect(out).not.toContain("<img src=x");
    expect(out).not.toContain("</script><script>alert(1)");
  });
});

describe("column roles and table kinds (report-schema §5b, §6)", () => {
  function withSemantics(): Report {
    const r = fixture();
    const source = r.sources.find((s) => s.kind === "table")?.id ?? "";
    const fact = r.facts[0]?.id ?? "";
    r.assumptions.push({ id: "A9", text: "Business model assumed: wholesale (a few customers hold most of the revenue).", affects: [] });
    r.roles = [
      {
        table_id: source,
        column: "unit_cost",
        role: "unit_cost",
        status: "assumed",
        source: "detector",
        evidence: [
          { kind: "name", text: 'header is "unit cost"' },
          { kind: "identity", text: `margin identity holds on {{${fact}}} of rows`, fact },
        ],
      },
    ];
    r.table_kinds = [{ table_id: source, kind: "period_summary", evidence: ["period", "amount"] }];
    r.business_model = { model: "wholesale", status: "assumed", assumption: "A9", signals: [] };
    return r;
  }

  it("shows the business model, the table's kind, and each role with its evidence and a clickable fact", async () => {
    const doc = await open(renderReportHtml(withSemantics()));
    const section = doc.querySelector("#semantics")?.parentElement;
    expect(section?.textContent).toContain("Business model: wholesale");
    expect(section?.textContent).toContain("period summary");
    expect(section?.textContent).toContain("unit_cost is unit cost");
    expect(section?.querySelector("button.num[data-fact]")).not.toBeNull();
  });

  it("an assumption that affects nothing prints no empty 'Affects' clause", async () => {
    const doc = await open(renderReportHtml(withSemantics()));
    const li = [...doc.querySelectorAll("#assumptions ~ ul li")].find((x) => x.textContent?.includes("Business model assumed"));
    expect(li?.textContent).not.toContain("Affects");
  });

  it("a report without them has no such section", async () => {
    const doc = await open(renderReportHtml(fixture()));
    expect(doc.querySelector("#semantics")).toBeNull();
  });
});

describe("the concentration section's share table (analysis-library §11.2)", () => {
  it("shows the latest period, the trailing year and each calendar year, even with three members or fewer", async () => {
    const r = fixture();
    const [a, b] = [r.facts[0]?.id ?? "", r.facts[1]?.id ?? ""];
    // Three members: no top-3, top-5 or top-10 share is stated in any period (§11.2), only the top-1 share and the HHI.
    r.concentration = [
      {
        metric_id: "revenue",
        dimension: "customer",
        column: "customer",
        pareto: [],
        shares: [
          { period: "2026-06", top1: a, hhi: b },
          { period: "ttm", top1: a, hhi: b },
          { period: "2025", top1: a, hhi: b },
          // A trend period: the history behind the HHI trend, not a row of the table.
          { period: "2026-05", top1: a, hhi: b },
        ],
      },
    ];
    const doc = await open(renderReportHtml(r));
    const rows = [...(doc.querySelector("#concentration")?.parentElement?.querySelectorAll("tbody th[scope=row]") ?? [])].map(
      (th) => th.textContent,
    );
    expect(rows).toEqual(["2026-06", "trailing year", "2025"]);
  });
});

describe("a report that read no numbers", () => {
  it("shows no period, whatever dates profiling saw", () => {
    const r = fixture();
    const html = renderReportHtml({
      ...r,
      summary: { ...r.summary, headline: "No numbers could be read from these files.", no_numbers: "headers_not_recognised" },
    });
    expect(html).toContain("What changed in your business · no period");
  });
});

describe("engine caveats (backtest pre-tag 5)", () => {
  /** The fixture's first finding, assuming three things in an order where the caveats come last. */
  const withCaveats = (): Report => {
    const r = fixture();
    const f = r.findings[0];
    if (!f) throw new Error("fixture has no finding");
    const plain = { id: "A90", text: "Plain assumption zz.", affects: [f.id] };
    const nominal = { id: "A91", text: "Nominal caveat zz.", affects: [f.id], caveat: "nominal" as const };
    const seasonal = { id: "A92", text: "Seasonal caveat zz.", affects: [f.id], caveat: "seasonal" as const };
    return {
      ...r,
      assumptions: [...r.assumptions, plain, nominal, seasonal],
      findings: [{ ...f, assumptions: ["A90", "A91", "A92"] }, ...r.findings.slice(1)],
    };
  };

  it("HTML: a finding's Assumes lists the seasonal caveat first, then the nominal one, then the rest", () => {
    const html = renderReportHtml(withCaveats());
    const at = (t: string) => html.indexOf(t);
    expect(at("Seasonal caveat zz.")).toBeGreaterThan(-1);
    expect(at("Seasonal caveat zz.")).toBeLessThan(at("Nominal caveat zz."));
    expect(at("Nominal caveat zz.")).toBeLessThan(at("Plain assumption zz."));
  });

  it("text summary: a Note line under the finding with a seasonal caveat, and the nominal caveat once after the findings", () => {
    const r = withCaveats();
    // A second listed finding carries the nominal caveat too: it must still be said only once.
    const [f1, f2] = r.findings;
    if (!f1 || !f2) throw new Error("fixture needs two findings");
    const two = { ...r, findings: [f1, { ...f2, assumptions: [...f2.assumptions, "A91"] }, ...r.findings.slice(2)] };
    const lines = reportSummaryText(two).split("\n");
    const i = lines.findIndex((l) => l === "  Note: Seasonal caveat zz.");
    expect(i).toBeGreaterThan(0);
    expect(lines[i - 1]).toMatch(/^ {2}\S/); // directly under the finding's claim
    expect(lines.filter((l) => l.includes("Nominal caveat zz."))).toEqual(["Note: Nominal caveat zz."]);
    expect(lines.filter((l) => l.includes("Plain assumption zz."))).toEqual([]);
  });

  it("text summary: no caveat line when no listed finding carries one", () => {
    expect(reportSummaryText(fixture())).not.toMatch(/Note: (?!some metric)/);
  });
});
