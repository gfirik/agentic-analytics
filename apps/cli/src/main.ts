import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { acquireLock, ENGINE_VERSION, ManagerError } from "@agentic-analytics/core";
import { mcpHttpHandler, serveStdio } from "@agentic-analytics/mcp";
import type { ReviewChoice, ReviewIO } from "@agentic-analytics/metrics";
import { createModelClient, dailyTokenLimit, type ModelClient, ModelError, resolveModelConfig } from "@agentic-analytics/models";
import type { SameColumnsChoice } from "@agentic-analytics/schema";
import { ServeError, startServer } from "@agentic-analytics/server";
import { duckdbVersion } from "@agentic-analytics/store";
import { defineCommand, runCommand as runCommand_, runMain } from "citty";
import { analyzeCommand, type ReviewPrompt, resumeCommand } from "./analyze.ts";
import { argsProblem, type CommandShape, currencyProblem, errorLine, portProblem } from "./args.ts";
import { collectPaths } from "./collect.ts";
import { exitCode, formatReport, runDoctor } from "./doctor.ts";
import { loadDotEnv } from "./env.ts";
import { evalCmd } from "./eval-command.ts";
import { askCommand, explainCommand, jobsList } from "./followup.ts";
import { dataDir, openedSettings } from "./home.ts";
import { runMetricsCommand } from "./metrics.ts";
import { lineReader } from "./prompt.ts";
import { NO_NUMBERS_EXIT, runCommand } from "./run.ts";
import { callLog, configFile, jobsRoot, logCall, print, runtime } from "./runtime.ts";
import { isStandalone, runtimeVersion } from "./standalone.ts";
import { openBrowser, ownRun, start } from "./start.ts";
import { todayOf, todayProblem } from "./today.ts";
import { UsageError, usageCommand } from "./usage.ts";
import { viewerFiles } from "./viewer-files.ts";

// .env from the folder `aa` runs in; one outside the repo is named (env.ts, security §6). The opened binary runs in
// whatever folder the system picks, often Downloads, so it reads only the person's own.
const opened = openedSettings(process.argv.slice(2));
if (opened && existsSync(".env")) print(`The .env here is not read. Settings go in ${opened}`);
loadDotEnv(import.meta.dirname, opened);
if (!opened && isStandalone(process.env) && !existsSync(".env")) loadDotEnv(import.meta.dirname, dataDir());

const doctor = defineCommand({
  meta: {
    name: "doctor",
    description: "Check Node, DuckDB, model providers, SearXNG and Docling; call each role's model once",
  },
  args: { models: { type: "boolean", description: "List the model ids each reachable provider serves" } },
  async run({ args }) {
    const file = configFile();
    const results = await runDoctor({
      nodeVersion: runtimeVersion(process.env, process.versions, process.version),
      duckdbVersion,
      fetch: globalThis.fetch,
      env: process.env,
      modelClient: (config) => createModelClient(config, { env: process.env, onCall: logCall }),
      ...(file !== undefined ? { configFile: file } : {}),
      ...(args.models ? { listModels: true } : {}),
    });
    process.stdout.write(formatReport(results));
    process.exitCode = exitCode(results);
  },
});

/** Unexpected server and MCP errors: the full detail goes to stderr, the caller gets a generic message. */
const logInternal = (err: unknown) =>
  process.stderr.write(`internal error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);

/** Terminal review: one letter per choice; edits are YAML typed or pasted, ended by an empty line. */
function terminalIO(): ReviewIO & Pick<ReviewPrompt, "files" | "version"> & { close(): void } {
  const rl = lineReader(process.stdin, process.stdout);
  const keys: Record<string, ReviewChoice> = { a: "accept", e: "edit", d: "drop" };
  return {
    show: (line) => process.stdout.write(`${line}\n`),
    async choose(question) {
      for (;;) {
        const answer = (await rl.question(`${question} [a]ccept / [e]dit / [d]rop: `)).trim().toLowerCase();
        const choice = keys[answer.charAt(0) || "a"];
        if (choice) return choice;
      }
    },
    async edit(yaml) {
      process.stdout.write(`Current definition:\n${yaml}Enter the new YAML, then an empty line:\n`);
      const lines: string[] = [];
      for (;;) {
        const line = await rl.question("");
        if (!line.trim()) break;
        lines.push(line);
      }
      return lines.join("\n");
    },
    async files() {
      for (;;) {
        const answer = (await rl.question("Add them together? [y]es / [n]o, use only one of them: ")).trim().toLowerCase().charAt(0);
        if (answer === "y") return "add";
        if (answer === "n") return "separate";
      }
    },
    async version(files) {
      for (;;) {
        const answer = (
          await rl.question(`${files.map((f, i) => `[${i + 1}] ${f}`).join(" / ")} / [b]oth, they are different sales: `)
        ).trim();
        if (/^b/i.test(answer)) return "both";
        if (files[Number(answer) - 1] !== undefined) return Number(answer) - 1;
      }
    },
    close: () => rl.close(),
  };
}

function terminalReview(): ReviewPrompt & { close(): void } {
  const io = terminalIO();
  return {
    show: io.show,
    choose: (q) => io.choose(q, ["accept", "edit", "drop"]),
    edit: io.edit,
    files: io.files,
    version: io.version,
    close: io.close,
  };
}

/** Stops the command with a one-line message (exit 1) when an argument is not usable. */
function refuse(command: string, problem: string | undefined): boolean {
  if (!problem) return false;
  process.stderr.write(`aa ${command}: ${problem}\n`);
  process.exitCode = 1;
  return true;
}

const analyze = defineCommand({
  meta: {
    name: "analyze",
    description: "Run a full job locally with a live stage view and metric review; write the report to <out>/agentic-analytics/",
  },
  args: {
    web: { type: "boolean", description: "Enable the web lane (sanitized SearXNG searches)" },
    objective: { type: "string", description: "The business goal recommendations are ranked by" },
    yes: { type: "boolean", description: "Keep drafted metrics as assumptions without asking" },
    "small-model": { type: "boolean", description: "Small-model mode" },
    "same-columns": { type: "string", description: "Files with the same columns: add (one table) or separate (measure one)" },
    "numbers-only": { type: "boolean", description: "No AI model needed: numbers, drivers and charts, without explanations or advice" },
    out: { type: "string", description: "Folder for the report (default: the current folder)" },
    open: { type: "boolean", description: "Open report.html when done" },
    currency: { type: "string", description: "ISO 4217 code for money columns with no currency marked" },
    today: { type: "string", description: "Today's date (YYYY-MM-DD)" },
    embedder: { type: "string", description: "'hash' for the offline embedder, else the configured transformers model" },
    log: { type: "boolean", description: "Write structured logs to stderr" },
  },
  async run({ args }) {
    if (refuse("analyze", todayProblem(args.today) ?? currencyProblem(args.currency))) return;
    if (args["same-columns"] && !["add", "separate"].includes(args["same-columns"])) throw new Error("--same-columns is add or separate");
    const paths = collectPaths(args._ as string[]);
    if (!paths.length) throw new Error("give one or more files or folders: aa analyze <paths…>");
    const rt = runtime(args.embedder);
    const review = args.yes ? undefined : terminalReview();
    try {
      const r = await analyzeCommand(
        {
          files: paths.map((p) => ({ name: basename(p), bytes: new Uint8Array(readFileSync(p)) })),
          options: {
            today: todayOf(args.today),
            ...(args.currency ? { currency: args.currency.toUpperCase() } : {}),
            ...(args.objective ? { objective: args.objective } : {}),
            ...(args["small-model"] ? { smallModel: true } : {}),
            ...(args["same-columns"] ? { sameColumns: args["same-columns"] as SameColumnsChoice } : {}),
            ...(args["numbers-only"] ? { numbersOnly: true } : {}),
            ...(args.web ? { web: true } : {}),
          },
          out: args.out ?? ".",
        },
        { manager: rt.manager(Boolean(args.log)), print, ...(review ? { review } : {}) },
      );
      process.exitCode = r.code;
      if (args.open && r.htmlPath) {
        openBrowser(pathToFileURL(r.htmlPath).href);
      }
    } finally {
      review?.close();
    }
  },
});

const ask = defineCommand({
  meta: { name: "ask", description: "Ask a follow-up question about a finished job; the answer is verified claims" },
  args: { job: { type: "positional", required: true }, question: { type: "positional", required: true } },
  async run({ args }) {
    const rt = runtime("hash");
    const manager = rt.manager();
    // An unknown job is said before a missing model is.
    await manager.report(args.job);
    await rt.preflight();
    process.exitCode = await askCommand(manager, args.job, args.question, print);
  },
});

const explain = defineCommand({
  meta: { name: "explain", description: "Show the computation behind a number: SQL, parameters, definition, input rows" },
  args: { job: { type: "positional", required: true }, fact: { type: "positional", required: true } },
  async run({ args }) {
    process.exitCode = await explainCommand(runtime("hash").manager(), args.job, args.fact, print);
  },
});

/** The page's files: inside the binary, or the build in a clone. */
const viewer = () => {
  const inside = viewerFiles();
  return inside ? { viewerFiles: inside } : { viewerDir: fileURLToPath(new URL("../../viewer/dist", import.meta.url)) };
};

const startCmd = defineCommand({
  meta: { name: "start", description: "Open agentic-analytics in your browser (what a double-click on the download does)" },
  args: {
    port: { type: "string", description: "First port to try (default 8080)" },
    browser: { type: "boolean", default: true, negativeDescription: "Only print the address" },
  },
  async run({ args }) {
    if (refuse("start", args.port === undefined ? undefined : portProblem(args.port))) return;
    // The binary has one embedder, so there is nothing to tell a person who only clicked.
    const rt = runtime(isStandalone(process.env) ? "hash" : undefined);
    const manager = rt.manager();
    const run = ownRun(dataDir(), ENGINE_VERSION);
    await start(
      {
        // This computer only: no host option, and no token to type unless the person set one.
        serve: async (port) => {
          const token = process.env.API_TOKEN;
          const s = await startServer(manager, {
            port,
            sendsTo: rt.sendsTo,
            onError: logInternal,
            version: ENGINE_VERSION,
            instance: run.id,
            ...(token ? { token } : {}),
            ...viewer(),
          });
          run.keep();
          return s.url;
        },
        mine: run.mine,
        open: args.browser ? openBrowser : () => {},
        print,
      },
      args.port === undefined ? undefined : Number(args.port),
    );
  },
});

const serveCmd = defineCommand({
  meta: { name: "serve", description: "Start the HTTP API (with the viewer at / and MCP at /mcp)" },
  args: {
    port: { type: "string", description: "Port (default 8080)" },
    host: { type: "string", description: "Interface to listen on (default 127.0.0.1)" },
    embedder: { type: "string", description: "'hash' for the offline embedder" },
    log: { type: "boolean", description: "Write structured logs to stderr" },
    "allow-no-auth": {
      type: "boolean",
      description: "Listen beyond localhost without API_TOKEN (only behind a proxy or a localhost-only port mapping)",
    },
  },
  async run({ args }) {
    const port = args.port ?? process.env.PORT ?? "8080";
    if (refuse("serve", portProblem(port))) return;
    const rt = runtime(args.embedder);
    const manager = rt.manager(Boolean(args.log));
    let cached: { at: number; value: Record<string, { ok: boolean; detail?: string }> } | undefined;
    const health = async () => {
      // The doctor's checks, at most once a minute (it calls the planner model once).
      if (cached && Date.now() - cached.at < 60_000) return cached.value;
      const file = configFile();
      const results = await runDoctor({
        nodeVersion: runtimeVersion(process.env, process.versions, process.version),
        duckdbVersion,
        fetch: globalThis.fetch,
        env: process.env,
        modelClient: (config) => createModelClient(config, { env: process.env, onCall: logCall }),
        ...(file !== undefined ? { configFile: file } : {}),
        roles: ["planner"],
      });
      const value = Object.fromEntries(results.map((r) => [r.name, { ok: r.status === "ok", detail: r.detail }]));
      cached = { at: Date.now(), value };
      return value;
    };
    const s = await startServer(manager, {
      port: Number(port),
      ...(args.host ? { hostname: args.host } : {}),
      ...(process.env.API_TOKEN ? { token: process.env.API_TOKEN } : {}),
      ...(args["allow-no-auth"] || process.env.AA_ALLOW_NO_AUTH === "1" ? { allowNoAuth: true } : {}),
      // Names this server may be reached by besides localhost (a LAN name, a Docker service name).
      allowedHosts: [
        ...(args.host && args.host !== "0.0.0.0" ? [args.host] : []),
        ...(process.env.AA_ALLOWED_HOSTS ?? "")
          .split(",")
          .map((h) => h.trim())
          .filter(Boolean),
      ],
      health,
      sendsTo: rt.sendsTo,
      onError: logInternal,
      mcp: mcpHttpHandler(manager, {
        version: ENGINE_VERSION,
        onError: logInternal,
        roots: (process.env.AA_MCP_ROOTS ?? "")
          .split(",")
          .map((r) => r.trim())
          .filter(Boolean),
      }),
      ...viewer(),
      version: ENGINE_VERSION,
    }).catch((err: unknown) => {
      // A refused network bind is a configuration message, not a crash.
      if (err instanceof ServeError) {
        process.stderr.write(`${err.message}\n`);
        process.exitCode = 1;
        return undefined;
      }
      throw err;
    });
    if (!s) return;
    print(`agentic-analytics API on ${s.url} (viewer at /, OpenAPI at /openapi.json, MCP at /mcp)`);
  },
});

const mcp = defineCommand({
  meta: { name: "mcp", description: "Start the MCP server on stdio (for Claude Desktop and other MCP clients)" },
  args: { embedder: { type: "string", description: "'hash' for the offline embedder" } },
  async run({ args }) {
    // stderr is safe on stdio (stdout carries the protocol): unexpected errors are logged, the client gets a short message.
    await serveStdio(runtime(args.embedder).manager(), { version: ENGINE_VERSION, onError: logInternal });
  },
});

const jobs = defineCommand({
  meta: { name: "jobs", description: "Manage jobs: ls, rm <id>, resume <id>" },
  subCommands: {
    ls: defineCommand({
      meta: { name: "ls", description: "List jobs" },
      async run() {
        process.exitCode = await jobsList(runtime("hash").manager(), print);
      },
    }),
    rm: defineCommand({
      meta: { name: "rm", description: "Delete a job and its data" },
      args: { job: { type: "positional", required: true } },
      async run({ args }) {
        await runtime("hash").manager().delete(args.job);
        print(`deleted ${args.job}`);
      },
    }),
    resume: defineCommand({
      meta: { name: "resume", description: "Continue a stopped job, or one waiting for your review, from where it stopped" },
      args: {
        job: { type: "positional", required: true },
        embedder: { type: "string", description: "'hash' for the offline embedder (a job keeps the one it was started with)" },
        out: { type: "string", description: "Folder for the report (default: the current folder)" },
      },
      async run({ args }) {
        const rt = runtime(args.embedder);
        const review = terminalReview();
        try {
          const r = await resumeCommand(args.job, args.out ?? ".", { manager: rt.manager(), print, review, preflight: rt.preflight });
          // A finished job that read no numbers still exits 0 here (interfaces §2).
          process.exitCode = r.code === NO_NUMBERS_EXIT ? 0 : r.code;
        } finally {
          review.close();
        }
      },
    }),
  },
});

const metrics = defineCommand({
  meta: { name: "metrics", description: "Draft, validate and confirm metric definitions for files, and show their SQL and values" },
  args: {
    yes: { type: "boolean", description: "Accept every drafted metric as an assumption without asking" },
    save: { type: "string", description: "Write the confirmed definitions to this YAML file (e.g. agentic-analytics.metrics.yaml)" },
    metrics: { type: "string", description: "Reuse definitions from this YAML file instead of drafting" },
    currency: { type: "string", description: "ISO 4217 code for money columns with no currency marked (default: none)" },
    today: { type: "string", description: "Today's date for the future-date check (YYYY-MM-DD)" },
  },
  async run({ args }) {
    if (refuse("metrics", todayProblem(args.today) ?? currencyProblem(args.currency))) return;
    const paths = collectPaths(args._ as string[]);
    if (!paths.length) throw new Error("give one or more files or folders: aa metrics <paths…>");
    let model: ModelClient | undefined;
    let modelError: string | undefined;
    try {
      model = createModelClient(resolveModelConfig(process.env, configFile()), { env: process.env, onCall: logCall });
    } catch (err) {
      // An invalid model config is reported, not hidden: drafting falls back and says why.
      modelError = err instanceof Error ? err.message : String(err);
    }
    const io = args.yes ? undefined : terminalIO();
    try {
      const outcome = await runMetricsCommand(
        {
          files: paths.map((p) => ({ name: basename(p), bytes: new Uint8Array(readFileSync(p)) })),
          yes: Boolean(args.yes),
          today: todayOf(args.today),
          ...(args.currency ? { currency: args.currency.toUpperCase() } : {}),
          ...(args.metrics ? { metricsFile: readFileSync(args.metrics, "utf8") } : {}),
        },
        {
          out: (l) => process.stdout.write(`${l}\n`),
          ...(io ? { io } : {}),
          ...(model ? { model } : {}),
          ...(modelError ? { modelError } : {}),
        },
      );
      if (outcome.ended) {
        process.exitCode = 1;
        return;
      }
      if (args.save) {
        writeFileSync(args.save, outcome.yaml);
        process.stdout.write(`\nSaved ${outcome.accepted} metric(s) to ${args.save}\n`);
      }
    } finally {
      io?.close();
    }
  },
});

const usage = defineCommand({
  meta: {
    name: "usage",
    description: "Tokens and calls per day, per role and per route, against each route's free-tier daily limit",
  },
  args: {
    day: { type: "string", description: "One UTC day, YYYY-MM-DD (default: every day in the log, newest first)" },
    log: { type: "string", description: "The call log to read (default data/logs/model-calls.jsonl); never written" },
    json: { type: "boolean", description: "Print JSON instead of text" },
  },
  run({ args }) {
    // The limits come from the route config (models §4): the built-in presets plus the config file's endpoints.
    let config: ReturnType<typeof resolveModelConfig>;
    try {
      config = resolveModelConfig(process.env, configFile());
    } catch (err) {
      process.stderr.write(`Model config not usable (${err instanceof Error ? err.message : String(err)}); using the built-in limits.\n`);
      config = resolveModelConfig({});
    }
    try {
      process.stdout.write(
        usageCommand(args.log ?? callLog(), {
          ...(args.day !== undefined ? { day: args.day } : {}),
          ...(args.json ? { json: true } : {}),
          limitOf: (r) => dailyTokenLimit(config, r),
        }),
      );
    } catch (err) {
      // A missing log or a bad --day is a usage mistake: one line, no stack.
      if (!(err instanceof UsageError || (err instanceof ModelError && err.code === "INVALID_ARGUMENT"))) throw err;
      process.stderr.write(`aa usage: ${err.message}\n`);
      process.exitCode = 1;
    }
  },
});

const run = defineCommand({
  meta: { name: "run", description: "Run a full job on files (or --resume a job folder) and write the draft report" },
  args: {
    dir: { type: "string", description: "Job folder (default: data/jobs/<timestamp>)" },
    resume: { type: "string", description: "Continue the interrupted job in this folder" },
    today: { type: "string", description: "Today's date for the future-date check (YYYY-MM-DD)" },
    currency: { type: "string", description: "ISO 4217 code for money columns with no currency marked" },
    objective: { type: "string", description: "The business goal recommendations are ranked by" },
    "small-model": { type: "boolean", description: "Small-model mode: fewer tool calls and findings, form-filling explanations" },
    web: {
      type: "boolean",
      description: "Enable the web lane: sanitized searches through SearXNG ($SEARXNG_URL, default http://localhost:8888)",
    },
    embedder: { type: "string", description: "'hash' for the offline embedder, else the configured transformers model" },
    log: { type: "boolean", description: "Write structured logs to stderr" },
  },
  async run({ args }) {
    if (refuse("run", todayProblem(args.today) ?? currencyProblem(args.currency))) return;
    const resume = args.resume;
    const paths = collectPaths(args._ as string[]);
    if (!resume && !paths.length) throw new Error("give files or folders (aa run <paths…>), or --resume <job folder>");
    const rt = runtime(args.embedder);
    await rt.preflight();
    const dir =
      resume ??
      args.dir ??
      join(
        jobsRoot(),
        new Date()
          .toISOString()
          .replace(/[-:.TZ]/g, "")
          .slice(0, 14),
      );
    const files = paths.map((p) => ({ name: basename(p), bytes: new Uint8Array(readFileSync(p)) }));
    // Held like any job's, so `aa jobs rm` or a server can't remove or rerun the folder under this run.
    mkdirSync(dir, { recursive: true });
    const release = acquireLock(dir);
    if (!release) throw new ManagerError("BUSY", `another process is running the job in ${dir}`);
    try {
      process.exitCode = await runCommand(
        {
          dir,
          files,
          ...(resume
            ? {}
            : {
                options: {
                  today: todayOf(args.today),
                  ...(args.currency ? { currency: args.currency.toUpperCase() } : {}),
                  ...(args.objective ? { objective: args.objective } : {}),
                  // --small-model, or the planner model's profile (models §4, agent-and-verifier §8).
                  ...(args["small-model"] || rt.smallModel ? { smallModel: true } : {}),
                  ...(args.web ? { web: true } : {}),
                },
              }),
        },
        {
          ...rt.deps({ today: todayOf(args.today), ...(args.web ? { web: true } : {}) }, Boolean(args.log)),
          out: print,
          // The resume hint must keep the embedder the job was indexed with.
          resumeFlags: [...(args.embedder ? ["--embedder", args.embedder] : []), ...(args.web ? ["--web"] : [])],
        },
      );
    } finally {
      release();
    }
  },
});

export const main = defineCommand({
  meta: { name: "aa", version: ENGINE_VERSION, description: "agentic-analytics: files in, verified report out" },
  subCommands: { analyze, ask, explain, start: startCmd, serve: serveCmd, mcp, jobs, eval: evalCmd, doctor, metrics, run, usage },
});

const given = process.argv.slice(2);
// A double-click gives no command: the binary opens the page.
const clicked = given.length === 0 && isStandalone(process.env);
const raw = clicked ? ["start"] : given;
// Help and version are citty's; everything else is checked and run here, so a mistake prints one line, not a stack.
if (raw.includes("--help") || raw.includes("-h") || (raw.length === 1 && raw[0] === "--version")) await runMain(main);
else {
  const fail = (line: string) => {
    process.stderr.write(`aa: ${line}\n`);
    process.exitCode = 1;
  };
  const problem = argsProblem(main as CommandShape, raw);
  if (problem) fail(problem);
  else
    await runCommand_(main, { rawArgs: raw }).catch((err: unknown) => {
      fail(errorLine(err));
      if (process.env.AA_DEBUG && err instanceof Error) process.stderr.write(`${err.stack}\n`);
    });
  // The window a double-click opened would close on the message.
  if (clicked && process.exitCode && process.stdin.isTTY) {
    const io = lineReader(process.stdin, process.stdout);
    await io.question("Press Enter to close. ").catch(() => "");
    io.close();
  }
}
