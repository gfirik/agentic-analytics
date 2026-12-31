import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Report, validateReport } from "@agentic-analytics/schema";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { renderReportHtml } from "../src/index.ts";
import { STYLES } from "../src/styles.ts";

const block = (from: string) => {
  const at = STYLES.indexOf(from);
  return STYLES.slice(at + from.length, STYLES.indexOf("}", at + from.length));
};
const tokens = (css: string) => new Map([...css.matchAll(/--([\w-]+):(#[0-9a-f]{6})/g)].map((m) => [m[1] ?? "", m[2] ?? ""]));

/** WCAG 2.x contrast ratio of two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r = 0, g = 0, bl = 0] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe("colour tokens", () => {
  const t = tokens(block(":root{"));

  it("there is one light look, whatever the computer is set to", () => {
    expect(STYLES).toContain("color-scheme:light");
    expect(STYLES).not.toMatch(/prefers-color-scheme|data-theme/);
  });

  it("white text on every segment colour, and every mark on paper, can be read", () => {
    expect(t.size).toBeGreaterThan(10);
    for (const s of ["s0", "s1", "s2"]) expect(contrast("#ffffff", t.get(s) ?? ""), s).toBeGreaterThanOrEqual(4.5);
    for (const m of ["up", "down", "ago", "s0", "s1", "s2"])
      expect(contrast(t.get(m) ?? "", t.get("paper") ?? ""), m).toBeGreaterThanOrEqual(3);
  });

  it("text reads on the field, the page and the paper", () => {
    for (const on of ["field", "bg", "paper"]) expect(contrast(t.get("ink") ?? "", t.get(on) ?? ""), on).toBeGreaterThanOrEqual(7);
    for (const text of ["muted", "accent", "bad", "good"])
      for (const on of ["bg", "paper"])
        expect(contrast(t.get(text) ?? "", t.get(on) ?? ""), `${text} on ${on}`).toBeGreaterThanOrEqual(4.5);
  });
});

describe("print", () => {
  const print = STYLES.slice(STYLES.indexOf("@media print{"));

  it("prints what the screen shows: closed parts are left out, but not how sure a finding is", async () => {
    const hidden = /(details\S+)\{display:none\}/.exec(print)?.[1];
    expect(hidden).toBeDefined();
    const res = validateReport(
      JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "schema", "test", "fixtures", "report.coffee-roaster.json"), "utf8")),
    );
    if (!res.ok) throw new Error(JSON.stringify(res.issues));
    const report: Report = res.report;
    const window = new Window();
    window.document.write(renderReportHtml(report));
    const kept = [...window.document.querySelectorAll("details")].filter((d) => !d.matches(hidden ?? "none"));
    expect(kept).toHaveLength(report.findings.length);
    expect(kept.every((d) => d.querySelector(":scope>summary")?.textContent?.startsWith("How sure is this?"))).toBe(true);
    const opened = window.document.querySelector("details.made");
    opened?.setAttribute("open", "");
    expect(opened?.matches(hidden ?? "none")).toBe(false);
    await window.happyDOM.close();
    expect(print).toContain(".numbers .grid{max-height:none;overflow:visible}");
  });
});
