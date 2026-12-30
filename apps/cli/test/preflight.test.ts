// The model check before a job starts: it names the exact fix, and takes seconds, not the whole analysis.
import { resolveModelConfig } from "@agentic-analytics/models";
import { describe, expect, it } from "vitest";
import { modelProblem } from "../src/preflight.ts";

const ollama = (models: string[]) =>
  (async () => new Response(JSON.stringify({ models: models.map((name) => ({ name })) }))) as unknown as typeof fetch;
const refused = (async () => {
  throw new TypeError("fetch failed");
}) as unknown as typeof fetch;
const hangs = ((_u: unknown, init?: RequestInit) =>
  new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)))) as unknown as typeof fetch;

const check = (env: Record<string, string>, f: typeof fetch) => modelProblem(resolveModelConfig(env), { env, fetch: f, timeoutMs: 50 });
const groq = {
  PLANNER_MODEL: "openai-compatible:groq:qwen/qwen3.8-27b",
  EXTRACTOR_MODEL: "openai-compatible:groq:qwen/qwen3.8-27b",
  JUDGE_MODEL: "openai-compatible:groq:qwen/qwen3.8-27b",
};

describe("modelProblem", () => {
  it("is nothing when Ollama has the model", async () => {
    expect(await check({}, ollama(["qwen3.5:9b"]))).toBeUndefined();
    expect(
      await check(
        { PLANNER_MODEL: "ollama:llama3", EXTRACTOR_MODEL: "ollama:llama3", JUDGE_MODEL: "ollama:llama3" },
        ollama(["llama3:latest"]),
      ),
    ).toBeUndefined();
  });

  it("says to start Ollama, pull the named model, or use a free key", async () => {
    const p = await check({}, refused);
    expect(p).toContain("Ollama is not running at http://localhost:11434");
    expect(p).toContain("ollama pull qwen3.5:9b");
    expect(p).toContain("GROQ_API_KEY");
    expect(p).toContain("aa doctor");
  });

  it("names a model Ollama does not have", async () => {
    expect(await check({}, ollama(["llama3:latest"]))).toContain("Ollama has no model qwen3.5:9b: run `ollama pull qwen3.5:9b`");
  });

  it("names a missing key, and a refused one", async () => {
    expect(await check(groq, ollama([]))).toContain("GROQ_API_KEY is not set");
    const unauthorized = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    expect(await check({ ...groq, GROQ_API_KEY: "test" }, unauthorized)).toContain("GROQ_API_KEY was refused");
    expect(await check({ ...groq, GROQ_API_KEY: "test" }, refused)).toContain("Can't reach groq");
  });

  it("gives a slow hosted endpoint the benefit of the doubt, not a silent Ollama", async () => {
    expect(await check({ ...groq, GROQ_API_KEY: "test" }, hangs)).toBeUndefined();
    expect(await check({}, hangs)).toContain("Ollama is not running");
  });

  it("is nothing when any route of the role works", async () => {
    const both = "openai-compatible:groq:openai/gpt-oss-120b|openai-compatible:openrouter:openai/gpt-oss-120b";
    const env = { PLANNER_MODEL: both, EXTRACTOR_MODEL: both, JUDGE_MODEL: both, OPENROUTER_API_KEY: "test" };
    expect(await check(env, (async () => new Response("{}")) as unknown as typeof fetch)).toBeUndefined();
  });
});
