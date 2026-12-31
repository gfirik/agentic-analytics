// The model check every door makes before a job starts (interfaces §2): without it a missing model shows up only at
// the first explanation, after all the earlier work. It asks each role's provider one cheap question.
import { routesOf } from "@agentic-analytics/models";
import type { Config } from "@agentic-analytics/schema";
import { ollamaHas, probeProvider, trimSlash } from "./providers.ts";

export interface PreflightDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetch: typeof fetch;
  readonly timeoutMs?: number;
}

type Route = ReturnType<typeof routesOf>[number];

const HOSTED_EXAMPLE =
  "or use a free hosted model: put GROQ_API_KEY in .env and set PLANNER_MODEL, EXTRACTOR_MODEL and JUDGE_MODEL to openai-compatible:groq:qwen/qwen3.8-27b";
const DOCTOR = "Run `aa doctor` to check your setup.";
/** The way on without a model, last so the fix for the model comes first. */
const WITHOUT = "Or run without a model: `aa analyze --numbers-only` gives every number, driver and chart, without explanations or advice.";

async function ollamaProblem(config: Config, route: Route, deps: PreflightDeps): Promise<string | undefined> {
  const baseUrl = trimSlash(config.providers.ollama?.base_url ?? "http://localhost:11434");
  const res = await probeProvider({ kind: "ollama", baseUrl }, deps);
  if (res.state !== "up") return `Ollama is not running at ${baseUrl}: start it and run \`ollama pull ${route.model}\`, ${HOSTED_EXAMPLE}`;
  return ollamaHas(res.models, route.model)
    ? undefined
    : `Ollama has no model ${route.model}: run \`ollama pull ${route.model}\`, ${HOSTED_EXAMPLE}`;
}

async function hostedProblem(config: Config, route: Route, deps: PreflightDeps): Promise<string | undefined> {
  const id = route.endpoint ?? "";
  const endpoint = config.providers["openai-compatible"]?.[id];
  if (!endpoint) return `no endpoint named "${id}" is configured: check the model settings in .env`;
  const keyName = endpoint.api_key_env;
  const res = await probeProvider(
    { kind: "openai-compatible", baseUrl: endpoint.base_url, keyEnv: keyName },
    { ...deps, listModels: false },
  );
  switch (res.state) {
    case "no-key":
      return `${res.variable} is not set: put a free key in .env (see .env.example)`;
    case "no-variable":
      return `${res.variable} is not set: add it to .env`;
    // Only a refused key is certain to fail the job; other answers may still serve the model calls.
    case "refused":
      return `${keyName ?? "the key"} was refused by ${id}: check the key in .env`;
    case "down":
      return `can't reach ${id} at ${endpoint.base_url}: check your network`;
    default:
      return undefined;
  }
}

/** Why a job could not get an answer from its models, with the fix; undefined when every role has a working route. */
export async function modelProblem(config: Config, deps: PreflightDeps): Promise<string | undefined> {
  const seen = new Map<string, Promise<string | undefined>>();
  const problem = (r: Route) => {
    const key = `${r.provider}:${r.endpoint ?? ""}:${r.model}`;
    const known = seen.get(key) ?? (r.provider === "ollama" ? ollamaProblem(config, r, deps) : hostedProblem(config, r, deps));
    seen.set(key, known);
    return known;
  };
  const roles = await Promise.all(
    (["planner", "extractor", "judge"] as const).map(async (role) => {
      const found = await Promise.all(routesOf(config.models[role]).map(problem));
      return found.every((p) => p !== undefined) ? found[0] : undefined;
    }),
  );
  const first = roles.find((p) => p !== undefined);
  return first && `No model to work with. ${first[0]?.toUpperCase()}${first.slice(1)}. ${DOCTOR} ${WITHOUT}`;
}
