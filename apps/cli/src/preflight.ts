// The model check every door makes before a job starts (interfaces §2): without it a missing model shows up only at
// the first explanation, after all the earlier work. It asks each role's provider one cheap question.
import { routesOf } from "@agentic-analytics/models";
import type { Config } from "@agentic-analytics/schema";

export interface PreflightDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetch: typeof fetch;
  readonly timeoutMs?: number;
}

type Route = ReturnType<typeof routesOf>[number];

const HOSTED_EXAMPLE =
  "or use a free hosted model: put GROQ_API_KEY in .env and set PLANNER_MODEL, EXTRACTOR_MODEL and JUDGE_MODEL to openai-compatible:groq:qwen/qwen3.8-27b";
const DOCTOR = "Run `aa doctor` to check your setup.";

const trim = (url: string) => url.replace(/\/+$/, "");
const timedOut = (err: unknown) => err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
/** `:latest` is the tag Ollama adds to a name given without one. */
const tagged = (name: string) => (name.includes(":") ? name : `${name}:latest`);

async function ollamaProblem(config: Config, route: Route, deps: PreflightDeps): Promise<string | undefined> {
  const base = trim(config.providers.ollama?.base_url ?? "http://localhost:11434");
  let names: string[];
  try {
    const res = await deps.fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(deps.timeoutMs ?? 2000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { models?: { name?: string }[] };
    names = (body.models ?? []).map((m) => tagged(String(m.name)));
  } catch {
    return `Ollama is not running at ${base}: start it and run \`ollama pull ${route.model}\`, ${HOSTED_EXAMPLE}`;
  }
  return names.includes(tagged(route.model))
    ? undefined
    : `Ollama has no model ${route.model}: run \`ollama pull ${route.model}\`, ${HOSTED_EXAMPLE}`;
}

async function hostedProblem(config: Config, route: Route, deps: PreflightDeps): Promise<string | undefined> {
  const id = route.endpoint ?? "";
  const endpoint = config.providers["openai-compatible"]?.[id];
  if (!endpoint) return `no endpoint named "${id}" is configured: check the model settings in .env`;
  const keyName = endpoint.api_key_env;
  const key = keyName ? deps.env[keyName] : undefined;
  if (keyName && !key) return `${keyName} is not set: put a free key in .env (see .env.example)`;
  const unset = /\$\{([A-Z0-9_]+)\}/.exec(endpoint.base_url)?.[1];
  if (unset) return `${unset} is not set: add it to .env`;
  try {
    const res = await deps.fetch(`${trim(endpoint.base_url)}/models`, {
      signal: AbortSignal.timeout(deps.timeoutMs ?? 2000),
      ...(key ? { headers: { authorization: `Bearer ${key}` } } : {}),
    });
    await res.body?.cancel();
    // Only a refused key is certain to fail the job; other answers may still serve the model calls.
    return res.status === 401 || res.status === 403 ? `${keyName ?? "the key"} was refused by ${id}: check the key in .env` : undefined;
  } catch (err) {
    // Some providers take longer than this to list their models: slow is not down.
    return timedOut(err) ? undefined : `can't reach ${id} at ${endpoint.base_url}: check your network`;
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
  return first && `No model to work with. ${first[0]?.toUpperCase()}${first.slice(1)}. ${DOCTOR}`;
}
