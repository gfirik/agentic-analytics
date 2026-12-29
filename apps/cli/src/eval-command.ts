// `aa eval` (docs/EVALS.md): the suites' arguments and which run each one starts.
import { fileURLToPath } from "node:url";
import {
  evalCommand,
  evalMatrix,
  evalRepeat,
  goldenEvalCommand,
  realEvalCommand,
  repeatPassed,
  runRolesSuite,
} from "@agentic-analytics/eval-runner";
import { fileCache, Router, resolveModelConfig } from "@agentic-analytics/models";
import { hashEmbedder, transformersEmbedder } from "@agentic-analytics/retrieval";
import { defineCommand } from "citty";
import { CACHE_ARG, nightlyArgs, noCacheFlag, repeatArgs } from "./eval-args.ts";
import { evalModelFor } from "./eval-models.ts";
import { configFile, logCall, modelsDir, print } from "./runtime.ts";
import { onlyIds, onlyProblem, replayProblem, resultsLocation } from "./standalone.ts";

/**
 * The generated-data suite `--suite` names: full, heldout (the held-out generated set, read only by release runs,
 * docs/specs/accuracy.md §9) or smoke (the default). An unknown name is refused rather than run as smoke.
 */
function generatedSuite(suite: string | undefined): "smoke" | "full" | "heldout" {
  if (suite === undefined || suite === "smoke" || suite === "full" || suite === "heldout") return suite ?? "smoke";
  throw new Error(`--suite must be smoke, full, heldout, real, golden or roles, not "${suite}"`);
}

export const evalCmd = defineCommand({
  meta: { name: "eval", description: "Run the eval suite on the generated datasets (or the real public ones) and update evals/RESULTS.md" },
  args: {
    suite: {
      type: "string",
      description:
        "smoke (4 datasets), full (the 30 development datasets), heldout (the held-out generated set; release runs only), real (public datasets; run `bun run eval:real:fetch` first) golden (the real datasets' golden sets) or roles (the role detector against the hand labels; no model); default smoke",
    },
    model: {
      type: "string",
      description: "baseline (scripted heuristic, no LLM), configured (the .env/config models), or a model like ollama:qwen3.5:9b",
    },
    "small-model": { type: "boolean", description: "Small-model mode" },
    embedder: { type: "string", description: "'hash' (default) or a transformers embedding model" },
    "keep-reports": { type: "string", description: "Keep each dataset's report.json in this folder" },
    "replay-drafts": {
      type: "string",
      description:
        "With --model baseline: a --keep-reports folder whose <dataset>.metrics.drafted.json answer the metric drafts (a real model's metrics, no model call)",
    },
    "results-dir": {
      type: "string",
      description: "Where results files and RESULTS.md go (default evals/results; ./eval-results with --answers)",
    },
    label: {
      type: "string",
      description: 'The model name in RESULTS.md, the README and the results file name, e.g. "vllm (Kaggle 2×T4) Qwen3.8-27B-AWQ"',
    },
    note: { type: "string", description: "A note shown above the run's table in RESULTS.md (hardware, caveats)" },
    passes: {
      type: "string",
      description:
        "Carry the run over up to this many passes (e.g. 2 nights): resume this row's unfinished jobs from its latest result instead of starting again",
    },
    only: {
      type: "string",
      description: "Comma-separated dataset ids to run (a chunk of a long run; needs --results-dir so it never lands in evals/results)",
    },
    answers: {
      type: "string",
      description: "With --suite real: a folder of your own answer files (<dataset>.yaml) instead of evals/real/answers",
    },
    models: {
      type: "string",
      description: "Comma-separated models to run the suite with one after another, each its own results row (the model matrix)",
    },
    data: {
      type: "string",
      description: "With --suite real: the folder holding the files the answer files name (default: the --answers folder)",
    },
    repeat: {
      type: "string",
      description:
        "Run the suite N times (N ≥ 2) with the response cache off and measure how often the runs agree (numbers, findings, driver, cause grade, action)",
    },
    ...CACHE_ARG,
    dataset: { type: "string", description: "With --suite golden: one dataset (default: every real dataset with a golden set)" },
    split: { type: "string", description: "With --suite golden: dev (default) or heldout (release runs only)" },
  },
  async run({ args }) {
    const model = args.model ?? "baseline";
    if ((args.answers || args.data) && args.suite !== "real") throw new Error("--answers and --data go with --suite real");
    if ((args.dataset || args.split) && args.suite !== "golden") throw new Error("--dataset and --split go with --suite golden");
    if (
      args.suite === "roles" &&
      ((args.model && args.model !== "baseline") || args["keep-reports"] || args["small-model"] || args["replay-drafts"] || args.models)
    )
      throw new Error(
        "--suite roles scores the detector with no model and takes --only (generated, real, or dataset ids) and --results-dir; the model tie-break's own measurement (roles-m15) is queued for the nightly slot",
      );
    if (args.suite === "golden" && (args["keep-reports"] || args["small-model"] || args["replay-drafts"] || args["results-dir"]))
      throw new Error("--suite golden takes --dataset, --split, --model and --embedder only (it writes evals/results/golden/)");
    if (
      (args.label || args.note || args.only !== undefined || args.passes !== undefined) &&
      (args.suite === "real" || args.suite === "golden")
    )
      throw new Error("--label, --note, --only and --passes go with --suite smoke|full|heldout");
    const nightly = nightlyArgs(
      { model, ...(args.label ? { label: args.label } : {}), ...(args.passes !== undefined ? { passes: args.passes } : {}) },
      () => resolveModelConfig(process.env, configFile()).models,
    );
    const checkoutResults = fileURLToPath(new URL("../../../evals/results", import.meta.url));
    // A chunk is a partial run: it must never become the published row in evals/results.
    // (--suite roles reads --only as a group or dataset ids and writes its own folder: no chunk is merged later.)
    const refused =
      (args.suite === "roles" ? undefined : onlyProblem(args.only, args["results-dir"], process.cwd(), checkoutResults)) ??
      replayProblem(args["replay-drafts"], args["results-dir"], process.cwd(), checkoutResults);
    if (refused) throw new Error(refused);
    const only = args.only === undefined ? undefined : onlyIds(args.only);
    const cacheDir = modelsDir();
    const where = resultsLocation(args["results-dir"], process.env, process.cwd(), checkoutResults, Boolean(args.answers));
    const noCache = noCacheFlag(args);
    const { repeat, cacheOff } = repeatArgs({
      ...(args.repeat !== undefined ? { repeat: args.repeat } : {}),
      ...(noCache ? { noCache: true } : {}),
      ...(args.suite !== undefined ? { suite: args.suite } : {}),
      ...(args.passes !== undefined ? { passes: args.passes } : {}),
    });
    if (repeat !== undefined && !noCache && (args.models !== undefined || model !== "baseline"))
      print("--repeat: the response cache is off, so every call is live (runs 2..N can't replay run 1)");
    const deps = {
      // Evals default to the hash embedder everywhere (deterministic, no download), unlike analyze.
      embedder: !args.embedder || args.embedder === "hash" ? hashEmbedder() : transformersEmbedder({ model: args.embedder, cacheDir }),
      print,
      // Shared across datasets: the router keeps each route's rate state, the cache makes reruns free (unless it's off).
      modelFor: evalModelFor({
        env: process.env,
        config: (env) => resolveModelConfig(env, configFile()),
        router: new Router(),
        cache: () => fileCache(process.env.AA_MODEL_CACHE ?? fileURLToPath(new URL("../../../evals/.cache", import.meta.url))),
        cacheOff,
        log: logCall,
      }),
    };
    if (args.models !== undefined) {
      if (args.suite !== undefined && args.suite !== "smoke" && args.suite !== "full" && args.suite !== "heldout")
        throw new Error(`--models runs --suite smoke, full or heldout, not ${args.suite}`);
      if (args.model || args.label || args.passes !== undefined || args["replay-drafts"])
        throw new Error(
          "--models runs a smoke, full or heldout suite per model: drop --model, --label, --passes and --replay-drafts, and use --suite smoke|full|heldout",
        );
      const runs = await evalMatrix(
        args.models
          .split(",")
          .map((m) => m.trim())
          .filter(Boolean),
        {
          suite: generatedSuite(args.suite),
          ...(args["small-model"] ? { smallModel: true } : {}),
          ...(args["keep-reports"] ? { keepReports: args["keep-reports"] } : {}),
          ...(args.note ? { note: args.note } : {}),
          ...(only?.length ? { only } : {}),
          ...(repeat !== undefined ? { repeat } : {}),
          resultsDir: where.dir,
          ...(where.page ? { resultsPage: where.page } : {}),
        },
        deps,
      );
      process.exitCode = runs.every((r) => (r.repeat ? repeatPassed(r.repeat) : r.result?.bars.every((b) => b.pass !== false))) ? 0 : 1;
      return;
    }
    if (args.suite === "roles") {
      const r = await runRolesSuite(
        {
          resultsDir: where.dir,
          ...(only?.length ? { only } : {}),
          dataDir: fileURLToPath(new URL("../../../evals/real/data", import.meta.url)),
          datasetsDir: fileURLToPath(new URL("../../../evals/datasets", import.meta.url)),
        },
        print,
      );
      process.exitCode = r.pass ? 0 : 1;
      return;
    }
    if (args.suite === "golden") {
      if (args.split !== undefined && args.split !== "dev" && args.split !== "heldout")
        throw new Error(`--split must be dev or heldout, not "${args.split}"`);
      // Scored, printed and written to evals/results/golden/; RESULTS.md shows only the committed baseline report
      // (evals/results/m14-baseline), so a local golden run never changes the page.
      const runs = await goldenEvalCommand(
        {
          model,
          resultsDir: where.dir,
          ...(args.dataset ? { dataset: args.dataset } : {}),
          split: args.split === "heldout" ? "heldout" : "dev",
          dataDir: fileURLToPath(new URL("../../../evals/real/data", import.meta.url)),
          answersDir: fileURLToPath(new URL("../../../evals/real/answers", import.meta.url)),
        },
        deps,
      );
      process.exitCode = runs.every((r) => r.completed) ? 0 : 1;
      return;
    }
    if (args.suite === "real") {
      const r = await realEvalCommand(
        {
          model,
          resultsDir: where.dir,
          ...(where.page ? { resultsPage: where.page } : {}),
          dataDir: args.data ?? args.answers ?? fileURLToPath(new URL("../../../evals/real/data", import.meta.url)),
          answersDir: args.answers ?? fileURLToPath(new URL("../../../evals/real/answers", import.meta.url)),
          ...(args["keep-reports"] ? { keepReports: args["keep-reports"] } : {}),
        },
        deps,
      );
      process.exitCode = r.datasets.every((d) => d.checks.every((c) => c.pass)) ? 0 : 1;
      return;
    }
    if (repeat !== undefined) {
      const { passes: _passes, ...named } = nightly;
      const r = await evalRepeat(
        {
          suite: generatedSuite(args.suite),
          model,
          repeat,
          ...(args["small-model"] ? { smallModel: true } : {}),
          ...(args["keep-reports"] ? { keepReports: args["keep-reports"] } : {}),
          ...(args.label ? { label: args.label } : {}),
          ...(args.note ? { note: args.note } : {}),
          ...(args["replay-drafts"] ? { replayDrafts: args["replay-drafts"] } : {}),
          ...named,
          ...(only?.length ? { only } : {}),
          resultsDir: where.dir,
        },
        deps,
      );
      process.exitCode = repeatPassed(r) ? 0 : 1;
      return;
    }
    const r = await evalCommand(
      {
        suite: generatedSuite(args.suite),
        model,
        ...(args["small-model"] ? { smallModel: true } : {}),
        ...(args["keep-reports"] ? { keepReports: args["keep-reports"] } : {}),
        ...(args.label ? { label: args.label } : {}),
        ...(args.note ? { note: args.note } : {}),
        ...(args["replay-drafts"] ? { replayDrafts: args["replay-drafts"] } : {}),
        // A configured run is named after its routes (its file keeps the "configured" name), and --passes checks
        // each role's model before carrying an earlier result on.
        ...nightly,
        ...(only?.length ? { only } : {}),
        resultsDir: where.dir,
        ...(where.page ? { resultsPage: where.page } : {}),
      },
      deps,
    );
    process.exitCode = r.bars.every((b) => b.pass !== false) ? 0 : 1;
  },
});
