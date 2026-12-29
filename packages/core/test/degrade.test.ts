// A failed or careless model step costs that step, not the report (agent-and-verifier §5–§7).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coffeeRoasterFiles } from "@agentic-analytics/eval-datasets";
import { type GenerateObjectArgs, type ModelClient, ModelError, type ModelErrorCode } from "@agentic-analytics/models";
import { hashEmbedder } from "@agentic-analytics/retrieval";
import { checkReportIntegrity, type JobEvent } from "@agentic-analytics/schema";
import { afterAll, describe, expect, it } from "vitest";
import { type JobOptions, runJob } from "../src/index.ts";
import { coffeePlanner } from "../testing/coffee-planner.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

type Override = (a: GenerateObjectArgs<unknown>, base: () => Promise<unknown>) => Promise<unknown> | undefined;

async function run(
  override: Override,
  options: Partial<JobOptions> = {},
  input?: { name: string; bytes: Uint8Array }[],
  strictModel = false,
) {
  const dir = mkdtempSync(join(tmpdir(), "aa-degrade-"));
  dirs.push(dir);
  const base = coffeePlanner();
  const model: ModelClient = {
    generateObject: (async (a: GenerateObjectArgs<unknown>) =>
      (await override(a, () => base.generateObject(a))) ?? base.generateObject(a)) as ModelClient["generateObject"],
    generateWithTools: (a) => base.generateWithTools(a),
    embed: (t) => base.embed(t),
  };
  const files = input ?? Object.entries(coffeeRoasterFiles()).map(([name, bytes]) => ({ name, bytes }));
  const events: JobEvent[] = [];
  const out = await runJob(
    { dir, files, options: { today: "2026-07-01", currency: "USD", ...options } },
    { model, embedder: hashEmbedder(), strictModel, onEvent: (e) => events.push(e) },
  );
  return { ...out, events };
}

const fail = (code: ModelErrorCode) => Promise.reject(new ModelError(code, "scripted failure"));
const warnings = (events: JobEvent[]) => events.flatMap((e) => (e.type === "warning" ? [e.code] : []));

describe("degrade, don't die", () => {
  it("a failed explanation or headline ships the code-written claims and title, with a note", async () => {
    const r = await run((a) =>
      a.prompt.startsWith("Write the explanation") || a.prompt === "Write the headline." ? fail("INVALID_OUTPUT") : undefined,
    );
    const f = r.report.findings[0];
    expect(f?.title).toBe("Revenue fell in 2026-04, mostly “wholesale”");
    expect(r.report.summary.headline).toBe(f?.title);
    expect(f?.claims.length).toBeGreaterThan(0);
    expect(f?.claims.every((c) => c.causal_grade === "observed")).toBe(true);
    expect(f?.confidence_reasons.join(" ")).toMatch(/model step failed/);
    expect(warnings(r.events)).toEqual(expect.arrayContaining(["EXPLAIN_FAILED", "HEADLINE_FAILED"]));
  }, 180_000);

  it("with a strict model a provider failure in any step fails the job: an eval must not score a cut-short run", async () => {
    const cases: [string, (a: GenerateObjectArgs<unknown>) => boolean][] = [
      ["EXPLAIN", (a) => a.prompt.startsWith("Write the explanation")],
      ["DECIDE", (a) => a.prompt === "Propose the candidate actions."],
      ["DECIDE", (a) => a.prompt === "Write the headline."],
    ];
    cases.push(["VERIFY", (a) => a.role === "judge"], ["EXPLAIN", (a) => a.role === "extractor"]);
    for (const [stage, hit] of cases)
      await expect(run((a) => (hit(a) ? fail("RATE_LIMITED") : undefined), {}, undefined, true)).rejects.toMatchObject({
        message: expect.stringContaining(stage),
        cause: { code: "RATE_LIMITED" },
      });
  }, 180_000);

  it("a rate limit in EXPLAIN and a timeout in DECIDE still give a report", async () => {
    const r = await run((a) =>
      a.role === "planner" ? fail(a.prompt === "Propose the candidate actions." ? "TIMEOUT" : "RATE_LIMITED") : undefined,
    );
    expect(r.report.findings.length).toBeGreaterThan(0);
    expect(r.report.recommendations).toEqual([]);
    expect(r.report.recommendations_note).toBe("step_failed");
  }, 180_000);

  it("a failed document search in small-model mode is a warning", async () => {
    const r = await run((a) => (a.role === "extractor" ? fail("RATE_LIMITED") : undefined), { smallModel: true });
    expect(warnings(r.events)).toContain("SEARCH_FAILED");
  }, 180_000);
});

describe("job output", () => {
  it("reads each chunk once per task", async () => {
    const seen: string[] = [];
    await run((a) => {
      if (a.role === "extractor") seen.push(`${a.system}\n${a.prompt}`);
      return undefined;
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen).size).toBe(seen.length);
  }, 180_000);

  it("a name with braces completes, shows as written and renders no number", async () => {
    // Six months in which most revenue comes from one customer whose name holds braces.
    const rows = ["date,customer,revenue"];
    for (let m = 1; m <= 6; m++) {
      rows.push(`2026-0${m}-10,Acme {{N1}} Ltd,9000`);
      rows.push(`2026-0${m}-11,Beta,${1000 + m}`, `2026-0${m}-12,Gamma,${1100 - m}`);
    }
    const r = await run(() => undefined, {}, [{ name: "sales.csv", bytes: new TextEncoder().encode(rows.join("\n")) }]);
    const text = JSON.stringify(r.report.findings);
    expect(text).toContain("Acme {\u200b{N1}\u200b} Ltd");
    expect(text).not.toContain("Acme {{N1}} Ltd");
    expect(checkReportIntegrity(r.report)).toEqual([]);
  }, 180_000);

  it("carries each finding's series, the drivers' total and the scorecard's points", async () => {
    const { report } = await run(() => undefined);
    const ids = new Set(report.facts.map((f) => f.id));
    const f = report.findings[0];
    expect(f?.series?.map((p) => p.period).slice(-2)).toEqual(["2026-05", "2026-06"]);
    expect(f?.series?.every((p) => ids.has(p.fact))).toBe(true);
    expect(report.facts.find((x) => x.id === f?.drivers_total)?.value).toBeCloseTo(-7900, 6);
    for (const row of report.scorecard?.rows ?? []) for (const p of row.series ?? []) expect(ids.has(p.fact)).toBe(true);
  }, 180_000);

  it("refuses bad recommendations and caps confidence at the finding's", async () => {
    const r = await run(async (a, base) => {
      if (a.prompt !== "Propose the candidate actions.") return undefined;
      const { object, usage } = (await base()) as { object: { candidates: Record<string, unknown>[] }; usage: unknown };
      const [first] = object.candidates;
      const check = first?.check as Record<string, unknown>;
      const scenario = first?.scenario as Record<string, unknown>;
      return {
        usage,
        object: {
          candidates: [
            { ...first, confidence: "high" },
            { ...first, action: "Keep revenue where it already is", check: { ...check, comparator: "<=" } },
            { ...first, action: "Change nothing", scenario: { type: "price_change", revenue: scenario.lost, low: 0, high: 0 } },
          ],
        },
      };
    });
    const reasons = r.report.verification.claims_dropped.map((d) => `${d.claim}: ${d.reason}`).join("\n");
    expect(reasons).toMatch(/Keep revenue where it already is: .*already meets/);
    expect(reasons).toMatch(/Change nothing: /);
    expect(r.report.recommendations).toHaveLength(1);
    const rec = r.report.recommendations[0];
    const level = { low: 0, medium: 1, high: 2 } as const;
    const backing = r.report.findings.find((x) => x.id === rec?.because[0]);
    expect(level[rec?.confidence ?? "high"]).toBeLessThanOrEqual(level[backing?.confidence ?? "low"]);
  }, 180_000);
});
