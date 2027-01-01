// What every command that runs or reads jobs shares: the config file, the call log, and the models, embedder, web
// lane and job manager built from the environment, the same way for every door.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createLogger, ENGINE_VERSION, type JobDeps, JobManager, jsonLines, type StoredOptions } from "@agentic-analytics/core";
import { coffeePlanner } from "@agentic-analytics/core/testing";
import {
  type CallRecord,
  createModelClient,
  describeRoleModel,
  fileCache,
  hostedModelHosts,
  type ModelClient,
  profileFor,
  resolveModelConfig,
} from "@agentic-analytics/models";
import { type Embedder, hashEmbedder, transformersEmbedder } from "@agentic-analytics/retrieval";
import { searxngProvider } from "@agentic-analytics/web";
import { parse } from "yaml";
import { dataDir, openedSettings } from "./home.ts";
import { modelProblem } from "./preflight.ts";
import { embedderChoice } from "./standalone.ts";

const CONFIG_FILE = "agentic-analytics.config.yaml";
let named = false;
/** The config file of the folder `aa` runs in, or of the person's own folder when the binary was opened (home.ts). Named once. */
export const configFile = (): unknown => {
  const path = resolve(openedSettings() ?? ".", CONFIG_FILE);
  if (!existsSync(path)) return undefined;
  if (!named) process.stderr.write(`aa: reading settings from ${JSON.stringify(path)}\n`);
  named = true;
  return parse(readFileSync(path, "utf8"));
};
export const jobsRoot = () => process.env.AA_JOBS_DIR ?? join(dataDir(), "jobs");
/** The call log `aa usage` reads. */
export const callLog = () => join(dataDir(), "logs", "model-calls.jsonl");
export const print = (l: string) => process.stdout.write(`${l}\n`);

/**
 * Every model call, with the provider and model that served it (M13a): appended to data/logs/model-calls.jsonl,
 * and echoed to stderr when AA_LOG_CALLS is set. No prompt or answer text is logged.
 */
export function logCall(c: CallRecord): void {
  const line = `${JSON.stringify({ at: new Date().toISOString(), ...c })}\n`;
  try {
    mkdirSync(dirname(callLog()), { recursive: true });
    appendFileSync(callLog(), line);
  } catch {
    // Logging must never stop a job (a read-only folder, for example).
  }
  if (process.env.AA_LOG_CALLS) process.stderr.write(line);
}

/** Where transformers models are cached (AA_MODELS_DIR, else the user cache). */
export const modelsDir = () => process.env.AA_MODELS_DIR ?? join(homedir(), ".cache", "agentic-analytics", "models");

/** The self-hosted SearXNG search provider (docker compose --profile web up -d searxng). */
const searxng = () =>
  searxngProvider({
    baseUrl: process.env.SEARXNG_URL ?? "http://localhost:8888",
    ...(process.env.SEARXNG_ENGINES ? { engines: process.env.SEARXNG_ENGINES } : {}),
  });

/** Models, embedder and web lane from the environment and config file, as every door uses them. */
export function runtime(embedderArg?: string) {
  const config = resolveModelConfig(process.env, configFile());
  // AA_DEMO_MODEL=scripted: the scripted coffee-roaster planner (no LLM), for the deterministic README demo only.
  const scripted = process.env.AA_DEMO_MODEL === "scripted";
  if (scripted) process.stderr.write("Scripted demo model (no LLM): a deterministic replay for examples/coffee-roaster.\n");
  const model: ModelClient = scripted
    ? coffeePlanner()
    : createModelClient(config, {
        env: process.env,
        onCall: logCall,
        ...(process.env.AA_MODEL_CACHE ? { cache: fileCache(process.env.AA_MODEL_CACHE) } : {}),
      });
  // The embedder this command indexes new jobs with: "hash" or a model name, kept in each job's options.
  const choice = embedderChoice(embedderArg, process.env);
  const embedderName = choice.kind === "hash" ? "hash" : (choice.model ?? config.models.embedder.model);
  if (choice.kind === "hash" && choice.notice) process.stderr.write(`${choice.notice}\n`);
  const embedders = new Map<string, Embedder>();
  const embedderFor = (name: string): Embedder => {
    const made = embedders.get(name) ?? (name === "hash" ? hashEmbedder() : transformersEmbedder({ model: name, cacheDir: modelsDir() }));
    embedders.set(name, made);
    return made;
  };
  const plannerProfile = profileFor(describeRoleModel(config.models.planner));
  const engine = {
    version: ENGINE_VERSION,
    // The report's provenance names the scripted planner when it ran, never a model that wasn't called.
    models: (["planner", "extractor", "judge"] as const).map((role) =>
      scripted
        ? { role, provider: "scripted", model: "coffee-roaster demo planner (no LLM)" }
        : { role, provider: config.models[role].provider, model: config.models[role].model },
    ),
  };
  const deps = (o: StoredOptions, log?: boolean): JobDeps => ({
    model,
    // A resumed job keeps the embedder its documents were indexed with.
    embedder: embedderFor(o.embedder ?? embedderName),
    engine,
    ...(o.web ? { web: { provider: searxng() } } : {}),
    ...(log ? { log: createLogger(jsonLines((l) => process.stderr.write(l))) } : {}),
  });
  const smallModel = plannerProfile?.smallModel === true;
  /** Throws, with the fix, when no model would answer. The scripted demo needs none. */
  const preflight = async () => {
    if (scripted) return;
    const problem = await modelProblem(config, { env: process.env, fetch: globalThis.fetch });
    if (problem) throw new Error(problem);
  };
  // Defaults live in the manager so every door (CLI, API, MCP, Telegram) runs the same job for the same files.
  const manager = (log?: boolean) =>
    new JobManager({
      root: jobsRoot(),
      model,
      deps: (o) => deps(o, log),
      preflight,
      defaults: { embedder: embedderName, ...(smallModel ? { smallModel: true } : {}) },
    });
  return { smallModel, deps, preflight, manager, sendsTo: scripted ? [] : hostedModelHosts(config) };
}
