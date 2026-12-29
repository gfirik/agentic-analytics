// `aa doctor` (docs/specs/interfaces.md §2): checks Node, DuckDB, model providers, SearXNG and Docling,
// prints fixes, and calls each role's model (planner, extractor, judge) with a one-line prompt when its provider
// is up. `--models` lists the model ids each reachable provider serves, to pick exact ids for the role settings.
// Only Node and DuckDB are required; everything else is optional, because the engine builds and tests
// with FakeModel and in-process embeddings (AGENTS.md §2.9).

import { describeRoleModel, type ModelClient, ModelError, type Role, resolveModelConfig, routesOf } from "@agentic-analytics/models";
import type { Config } from "@agentic-analytics/schema";
import { z } from "zod";
import { errorMessage, ollamaHas, type ProbeResult, probeProvider, trimSlash, usable } from "./providers.ts";

export type CheckStatus = "ok" | "missing" | "error";

export interface CheckResult {
  readonly name: string;
  readonly status: CheckStatus;
  readonly detail: string;
  readonly required: boolean;
  readonly fix?: string;
}

export type Env = Readonly<Record<string, string | undefined>>;

export interface DoctorDeps {
  readonly nodeVersion: string;
  readonly duckdbVersion: () => Promise<string>;
  readonly fetch: typeof fetch;
  readonly env: Env;
  /** Builds the client used for the one-line model call; tests inject FakeModel. */
  readonly modelClient: (config: Config) => ModelClient;
  /** Parsed agentic-analytics.config.yaml, if present. */
  readonly configFile?: unknown;
  readonly timeoutMs?: number;
  readonly now?: () => number;
  /** The roles whose model gets the one-line call (default all three; the serve health check calls the planner only). */
  readonly roles?: readonly Role[];
  /** List every model id a reachable provider serves (`aa doctor --models`). */
  readonly listModels?: boolean;
}

const ROLES: readonly Role[] = ["planner", "extractor", "judge"];

const MIN_NODE_MAJOR = 22;

export async function runDoctor(deps: DoctorDeps): Promise<CheckResult[]> {
  // 10 s: OpenRouter's /models answers with every model it serves (hundreds), which takes about 4 s.
  const timeoutMs = deps.timeoutMs ?? 10_000;
  const probing = { env: deps.env, fetch: deps.fetch, timeoutMs };
  const searxngUrl = trimSlash(deps.env.SEARXNG_URL ?? "http://localhost:8888");
  const doclingUrl = trimSlash(deps.env.DOCLING_URL ?? "http://localhost:5001");
  const service = (name: string, url: string, fix: string) => checkService(name, url, deps.fetch, timeoutMs, fix);

  let config: Config | undefined;
  let configError: CheckResult | undefined;
  try {
    config = resolveModelConfig(deps.env, deps.configFile);
  } catch (err) {
    configError = {
      name: "model config",
      status: "error",
      detail: errorMessage(err),
      required: false,
      fix: "fix PLANNER_MODEL/EXTRACTOR_MODEL/JUDGE_MODEL or agentic-analytics.config.yaml",
    };
  }

  const ollamaUrl = trimSlash(config?.providers.ollama?.base_url ?? "http://localhost:11434");
  const endpoints = Object.entries(config?.providers["openai-compatible"] ?? {});
  const ids = ["ollama", ...endpoints.map(([id]) => id)];
  const [duckdb, searxng, docling, ...probes] = await Promise.all([
    checkDuckdb(deps.duckdbVersion),
    service("searxng", `${searxngUrl}/healthz`, "optional web lane: docker compose --profile web up -d"),
    service("docling", `${doclingUrl}/health`, "optional hard-PDF parser: docker compose --profile docling up -d"),
    probeProvider({ kind: "ollama", baseUrl: ollamaUrl }, probing),
    ...endpoints.map(([, e]) => probeProvider({ kind: "openai-compatible", baseUrl: e.base_url, keyEnv: e.api_key_env }, probing)),
  ]);
  const probed = new Map(probes.map((r, i) => [ids[i] as string, r]));
  const providers = probes.map((r, i) =>
    i === 0 ? ollamaCheck(ollamaUrl, r) : hostedCheck(ids[i] as string, endpoints[i - 1]?.[1].api_key_env, r, timeoutMs, deps),
  );
  const calls = config
    ? await Promise.all((deps.roles ?? ROLES).map((role) => checkModelCall(config, role, probed, deps)))
    : configError
      ? [configError]
      : [];
  return [checkNode(deps.nodeVersion), duckdb, ...providers, ...calls, searxng, docling];
}

export function checkNode(version: string): CheckResult {
  const major = Number.parseInt(version.replace(/^v/, "").split(".")[0] ?? "", 10);
  if (Number.isFinite(major) && major >= MIN_NODE_MAJOR) {
    return { name: "node", status: "ok", detail: version, required: true };
  }
  return { name: "node", status: "error", detail: `${version} (need >= ${MIN_NODE_MAJOR})`, required: true, fix: "install Node 22+" };
}

async function checkDuckdb(version: () => Promise<string>): Promise<CheckResult> {
  try {
    return { name: "duckdb", status: "ok", detail: await version(), required: true };
  } catch (err) {
    return { name: "duckdb", status: "error", detail: errorMessage(err), required: true, fix: "reinstall dependencies: bun install" };
  }
}

function ollamaCheck(baseUrl: string, res: ProbeResult): CheckResult {
  if (res.state !== "up") {
    return {
      name: "ollama",
      status: "missing",
      detail: `not reachable at ${baseUrl} (${"reason" in res ? res.reason : res.state})`,
      required: false,
      fix: "optional: install Ollama and pull a tool-calling model, or set a free OpenAI-compatible key in .env",
    };
  }
  return {
    name: "ollama",
    status: "ok",
    detail: res.models.length ? `reachable, models: ${res.models.join(", ")}` : "reachable, no models pulled",
    required: false,
  };
}

function hostedCheck(id: string, keyEnv: string | undefined, res: ProbeResult, timeoutMs: number, deps: DoctorDeps): CheckResult {
  const check = (status: CheckStatus, detail: string, fix?: string): CheckResult => ({
    name: `openai-compatible:${id}`,
    status,
    detail,
    required: false,
    ...(fix ? { fix } : {}),
  });
  switch (res.state) {
    case "no-key":
      return check("missing", `${res.variable} not set`, `optional: put a free ${res.variable} in .env`);
    case "no-variable":
      return check("missing", `${res.variable} not set`, `add ${res.variable} to .env`);
    case "refused":
    case "down":
      return check("error", `not reachable (${res.reason})`, keyEnv ? `check ${keyEnv} and network` : "check the base_url");
    case "slow":
      return check("ok", `slow to answer: no model list within ${timeoutMs / 1000}s`);
    case "no-list":
      return check("ok", `reachable, no model list (${res.reason})`);
    case "up": {
      const count = `reachable, ${res.models.length} model(s)`;
      return check("ok", deps.listModels && res.models.length ? `${count}: ${[...res.models].sort().join(", ")}` : `${count} listed`);
    }
  }
}

/** Why no job could use this route; undefined when it can be tried. */
function routeProblem(route: ReturnType<typeof routesOf>[number], probed: ReadonlyMap<string, ProbeResult>) {
  const ollama = route.provider === "ollama";
  const res = probed.get(ollama ? "ollama" : (route.endpoint ?? ""));
  if (!res || !usable(res)) return { why: `${ollama ? "ollama" : `openai-compatible:${route.endpoint}`} not reachable` };
  if (ollama && res.state === "up" && !ollamaHas(res.models, route.model))
    return { why: `Ollama has no model ${route.model}`, pull: route.model };
  return undefined;
}

/**
 * The one-line prompt (ROADMAP M1) for one role: only attempted when one of the role's routes can be used, the same
 * rule the check before a job applies. The planner's line keeps the name "model call" (the serve health check reports
 * it under that name).
 */
async function checkModelCall(
  config: Config,
  role: Role,
  probed: ReadonlyMap<string, ProbeResult>,
  deps: DoctorDeps,
): Promise<CheckResult> {
  const m = config.models[role];
  const label = describeRoleModel(m);
  const name = role === "planner" ? "model call" : `model call (${role})`;
  const problems = routesOf(m).map((r) => routeProblem(r, probed));
  const first = problems[0];
  if (first && problems.every((p) => p !== undefined)) {
    return {
      name,
      status: first.pull ? "error" : "missing",
      detail: `skipped: ${role} ${label} — ${first.why}`,
      required: false,
      fix: first.pull
        ? `run \`ollama pull ${first.pull}\``
        : `optional: start the ${role}'s provider, or set ${role.toUpperCase()}_MODEL to a reachable one`,
    };
  }
  const now = deps.now ?? (() => performance.now());
  const started = now();
  try {
    const { object } = await deps.modelClient(config).generateObject({
      role,
      schema: z.object({ reply: z.string() }),
      system: "You are a health check. Answer with JSON only.",
      prompt: 'Reply with {"reply": "OK"}.',
      maxRetries: 1,
    });
    const seconds = ((now() - started) / 1000).toFixed(1);
    return {
      name,
      status: "ok",
      detail: `${role} ${label} replied "${object.reply.slice(0, 40)}" in ${seconds}s`,
      required: false,
    };
  } catch (err) {
    const code = err instanceof ModelError ? `${err.code}: ` : "";
    return {
      name,
      status: "error",
      detail: `${role} ${label} failed (${code}${errorMessage(err)})`,
      required: false,
      fix: "check that the model is pulled/available and supports JSON output",
    };
  }
}

async function checkService(name: string, url: string, f: typeof fetch, timeoutMs: number, fix: string): Promise<CheckResult> {
  const missing = (reason: string): CheckResult => ({
    name,
    status: "missing",
    detail: `not reachable at ${url} (${reason})`,
    required: false,
    fix,
  });
  try {
    const res = await f(url, { signal: AbortSignal.timeout(timeoutMs) });
    await res.body?.cancel();
    return res.ok ? { name, status: "ok", detail: `reachable at ${url}`, required: false } : missing(`HTTP ${res.status}`);
  } catch (err) {
    return missing(errorMessage(err));
  }
}

export function formatReport(results: readonly CheckResult[]): string {
  const icon: Record<CheckStatus, string> = { ok: "✓", missing: "–", error: "✗" };
  const width = Math.max(...results.map((r) => r.name.length));
  const lines = ["agentic-analytics doctor", ""];
  for (const r of results) {
    lines.push(`  ${icon[r.status]} ${r.name.padEnd(width)}  ${r.detail}`);
    if (r.fix && r.status !== "ok") lines.push(`    ${" ".repeat(width)}  fix: ${r.fix}`);
  }
  const providers = results.filter((r) => r.name === "ollama" || r.name.startsWith("openai-compatible:"));
  const reachable = providers.filter((r) => r.status === "ok").map((r) => r.name);
  lines.push("");
  lines.push(
    reachable.length
      ? `Model providers reachable: ${reachable.join(", ")}`
      : "Model providers reachable: none. That's fine for building and tests (FakeModel); real runs need one.",
  );
  return `${lines.join("\n")}\n`;
}

/** 1 only when a required check fails; optional services never fail the doctor. */
export function exitCode(results: readonly CheckResult[]): 0 | 1 {
  return results.some((r) => r.required && r.status !== "ok") ? 1 : 0;
}
