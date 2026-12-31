// A numbers-only job (interfaces §1) needs no model: every number, driver and chart, no explanations and no advice.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { coffeeRoasterFiles } from "@agentic-analytics/eval-datasets";
import type { ModelClient } from "@agentic-analytics/models";
import type { Embedder } from "@agentic-analytics/retrieval";
import { checkReportIntegrity, type JobEvent } from "@agentic-analytics/schema";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JobManager, runJob } from "../src/index.ts";

const dirs: string[] = [];
const folder = () => {
  const d = mkdtempSync(join(tmpdir(), "aa-numbers-"));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const called = () => {
  throw new Error("a numbers-only job must not call a model");
};
const model = { generateObject: called, generateWithTools: called, embed: called } as unknown as ModelClient;
const embedder: Embedder = { id: "never", embed: called };
const all = () => Object.entries(coffeeRoasterFiles()).map(([name, bytes]) => ({ name, bytes }));
const options = { today: "2026-07-01", currency: "USD", numbersOnly: true } as const;

describe("a numbers-only job", () => {
  let out: Awaited<ReturnType<typeof runJob>>;
  const events: JobEvent[] = [];
  beforeAll(async () => {
    out = await runJob(
      { dir: folder(), files: all(), options },
      {
        model,
        embedder,
        engine: { version: "test", models: [{ role: "planner", provider: "ollama", model: "configured-but-unused" }] },
        onEvent: (e) => events.push(e),
      },
    );
  }, 180_000);

  it("finds and verifies the change without calling a model or an embedder", () => {
    const r = out.report;
    expect(r.findings[0]?.title).toBe("Revenue fell in 2026-04, mostly “wholesale”");
    expect(r.summary.headline).toBe(r.findings[0]?.title);
    expect(r.findings.every((f) => f.claims.length > 0 && f.claims.every((c) => c.causal_grade === "observed"))).toBe(true);
    expect(r.verification.numbers_checked).toBeGreaterThan(0);
    expect(r.verification.numbers_mismatched).toBe(0);
    expect(checkReportIntegrity(r)).toEqual([]);
  });

  it("says what it leaves out, and never that something failed", () => {
    const r = out.report;
    expect(r.recommendations).toEqual([]);
    expect(r.recommendations_note).toBe("no_model");
    expect(JSON.stringify(r)).not.toMatch(/model step failed|Run the job again/);
    expect(r.findings[0]?.confidence_reasons.join(" ")).toMatch(/without an AI model/);
    expect(r.assumptions.some((a) => /documents and emails were not read/i.test(a.text))).toBe(true);
    expect(events.filter((e) => e.type === "warning")).toEqual([]);
  });

  it("names who the money comes from, largest first", () => {
    const by = out.report.concentration?.find((c) => c.pareto[0]?.largest);
    const amounts = (by?.pareto[0]?.largest ?? []).map((m) => out.report.facts.find((f) => f.id === m.value)?.value ?? 0);
    expect(amounts.length).toBeGreaterThan(1);
    expect(amounts).toEqual([...amounts].sort((a, b) => b - a));
  });

  it("names no model in the report, because none was called", () => {
    expect(out.report.engine.models).toEqual([]);
  });
});

describe("the job manager and a numbers-only job", () => {
  const manager = () =>
    new JobManager({
      root: folder(),
      model,
      deps: () => ({ model, embedder }),
      preflight: async () => {
        throw new Error("no model");
      },
    });

  it("skips the model check for it alone, and its questions are refused with the reason", async () => {
    const m = manager();
    const files = all().filter((f) => f.name.endsWith(".xlsx"));
    await expect(m.create(files, { today: "2026-07-01" })).rejects.toMatchObject({ code: "NO_MODEL" });
    const s = await m.create(files, options);
    const done = await m.wait(s.job_id);
    expect(done).toMatchObject({ status: "done", numbers_only: true });
    expect((await m.report(s.job_id)).assumptions.some((a) => /documents and emails/i.test(a.text))).toBe(false);
    await expect(m.ask(s.job_id, "Why did revenue fall?")).rejects.toMatchObject({ code: "NO_MODEL" });
  }, 180_000);
});
