// The one provider probe `aa doctor` and the job's model check share, and that the two agree on what is broken.
import { resolveModelConfig } from "@agentic-analytics/models";
import { FakeModel } from "@agentic-analytics/models/testing";
import { describe, expect, it } from "vitest";
import { formatReport, runDoctor } from "../src/doctor.ts";
import { modelProblem } from "../src/preflight.ts";
import { probeProvider } from "../src/providers.ts";

type Answer = (url: string) => Response;
const answers = (a: Answer) => (async (url: unknown) => a(String(url))) as unknown as typeof fetch;
const json = (body: unknown, status = 200) => answers(() => new Response(JSON.stringify(body), { status }));
const unreachable = answers(() => {
  throw new TypeError("fetch failed");
});
const hangs = ((_u: unknown, init?: RequestInit) =>
  new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)))) as unknown as typeof fetch;

const ollama = { kind: "ollama", baseUrl: "http://localhost:11434/" } as const;
const hosted = { kind: "openai-compatible", baseUrl: "https://x.test/v1/", keyEnv: "X_KEY" } as const;
const env = { X_KEY: "secret-123" };
const probe = (p: typeof ollama | typeof hosted, f: typeof fetch) => probeProvider(p, { env, fetch: f, timeoutMs: 50 });

describe("probeProvider", () => {
  it("lists the model names, trimming the base URL's slash and sending the key", async () => {
    const seen: [string, unknown][] = [];
    const f = ((url: unknown, init?: RequestInit) => {
      seen.push([String(url), (init?.headers as Record<string, string> | undefined)?.authorization]);
      return Promise.resolve(new Response(JSON.stringify({ data: [{ id: "a" }], models: [{ name: "b" }] })));
    }) as unknown as typeof fetch;
    expect(await probe(hosted, f)).toEqual({ state: "up", models: ["a"] });
    expect(await probe(ollama, f)).toEqual({ state: "up", models: ["b"] });
    expect(seen).toEqual([
      ["https://x.test/v1/models", "Bearer secret-123"],
      ["http://localhost:11434/api/tags", undefined],
    ]);
  });

  it("tells a refused key from an endpoint that only can't list, is slow or is down", async () => {
    expect((await probe(hosted, json({}, 401))).state).toBe("refused");
    expect((await probe(hosted, json({}, 403))).state).toBe("refused");
    expect((await probe(hosted, json({}, 404))).state).toBe("no-list");
    expect((await probe(hosted, hangs)).state).toBe("slow");
    expect((await probe(hosted, unreachable)).state).toBe("down");
    // Ollama is local: silence or any error answer means it is not running.
    expect((await probe(ollama, hangs)).state).toBe("down");
    expect((await probe(ollama, json({}, 500))).state).toBe("down");
  });

  it("names a missing key or address variable without calling anything", async () => {
    const never = answers(() => {
      throw new Error("called");
    });
    expect(await probeProvider(hosted, { env: {}, fetch: never })).toEqual({ state: "no-key", variable: "X_KEY" });
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a ${VAR} placeholder left in a URL, not a JS template
    const account = { ...hosted, baseUrl: "https://x.test/${X_ACCOUNT_ID}/v1" };
    expect(await probeProvider(account, { env, fetch: never })).toEqual({ state: "no-variable", variable: "X_ACCOUNT_ID" });
  });

  it("never repeats the key in a reason", async () => {
    const leaky = answers(() => {
      throw new TypeError("Headers.append: Bearer secret-123 is an invalid header value");
    });
    expect(JSON.stringify(await probe(hosted, leaky))).not.toContain("secret-123");
  });
});

describe("aa doctor and the check before a job agree", () => {
  const groq = "openai-compatible:groq:llama";
  const hostedEnv = { PLANNER_MODEL: groq, EXTRACTOR_MODEL: groq, JUDGE_MODEL: groq, GROQ_API_KEY: "secret-123" };
  const short = { PLANNER_MODEL: "ollama:llama3", EXTRACTOR_MODEL: "ollama:llama3", JUDGE_MODEL: "ollama:llama3" };

  /** Whether each calls the setup broken: preflight has a problem, doctor has a planner call that is not ok. */
  async function verdicts(e: Record<string, string>, f: typeof fetch) {
    const preflight = await modelProblem(resolveModelConfig(e), { env: e, fetch: f, timeoutMs: 50 });
    const results = await runDoctor({
      nodeVersion: "v22.13.0",
      duckdbVersion: async () => "v1",
      fetch: f,
      env: e,
      modelClient: () => new FakeModel([{ role: "planner", object: { reply: "OK" } }]),
      roles: ["planner"],
      timeoutMs: 50,
    });
    expect(formatReport(results)).not.toContain("secret-123");
    const call = results.find((r) => r.name === "model call");
    return { preflight: preflight !== undefined, doctor: call?.status !== "ok", results };
  }

  const cases: [string, Record<string, string>, typeof fetch, boolean][] = [
    ["an unreachable Ollama", {}, unreachable, true],
    ["a silent Ollama", {}, hangs, true],
    ["an unreachable hosted endpoint", hostedEnv, unreachable, true],
    ["a 401", hostedEnv, json({}, 401), true],
    ["an endpoint that can't list its models", hostedEnv, json({}, 404), false],
    ["a slow hosted endpoint", hostedEnv, hangs, false],
    ["a model Ollama lacks", {}, json({ models: [{ name: "llama3:latest" }] }), true],
    ["a name without :latest", short, json({ models: [{ name: "llama3:latest" }] }), false],
  ];
  it.each(cases)("%s", async (_name, e, f, broken) => {
    expect(await verdicts(e, f)).toMatchObject({ preflight: broken, doctor: broken });
  });

  it("says what to pull when Ollama lacks the model", async () => {
    const { results } = await verdicts({}, json({ models: [] }));
    expect(results.find((r) => r.name === "model call")).toMatchObject({
      status: "error",
      detail: "skipped: planner ollama:qwen3.5:9b — Ollama has no model qwen3.5:9b",
      fix: "run `ollama pull qwen3.5:9b`",
    });
  });

  it("accepts a role whose fallback works, as the check before a job does", async () => {
    const both = "openai-compatible:groq:openai/gpt-oss-120b|openai-compatible:openrouter:openai/gpt-oss-120b";
    const e = { PLANNER_MODEL: both, EXTRACTOR_MODEL: both, JUDGE_MODEL: both, OPENROUTER_API_KEY: "test" };
    expect(await verdicts(e, json({ data: [] }))).toMatchObject({ preflight: false, doctor: false });
  });
});
