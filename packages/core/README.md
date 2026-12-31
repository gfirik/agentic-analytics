# @agentic-analytics/core

The job runner: the pipeline state machine with checkpoints, the event bus, structured logging, and the job manager every door uses.

The manager keeps the queue and events; `status-file.ts` is a job's on-disk status, and `job-claims.ts` decides who may touch a job.

- **Spec:** docs/ARCHITECTURE.md §2
- **Status:** built in M7; VERIFY since M9; RENDER, the metric-confirmation pause, the job manager and follow-ups since M10.

## Public API

- `runJob({ dir, jobId?, files?, options? }, deps)` runs a job in a folder: `input/`, `job.duckdb`, `metrics.drafted.json`, `report.draft.json`, `report.json` (verified) and `report.html`.
  - METRICS_DRAFT writes `metrics.drafted.json` (`DRAFTED_METRICS`) as soon as the draft is validated, before anything can fail on it: the drafts as proposed (`proposals`), `accepted`, `rejected` with reasons, `assumptions`, the `source` (model or fallback) and, when the fallback replaced an all-invalid model draft, that `model_draft`. A failed job keeps it, so a bad draft can be inspected.
  - Re-running the same folder resumes it. Completed stages are skipped, and the interrupted stage is reset and re-run.
  - `deps`: `{ model, embedder, reranker?, log?, engine?, now?, onEvent? }`.
  - `options`: `{ today, currency?, objective?, smallModel?, numbersOnly?, sameColumns?, web?, autoConfirm?, budget? }`. With `autoConfirm: false` the job pauses at AWAIT_CONFIRM (an `awaiting_confirmation` event; `runJob` throws `JobError("AWAITING_CONFIRMATION")`) until `confirmJobMetrics(dir, yaml)` stores validated definitions (and any `roles:` block: every role posted becomes `confirmed`); the next run continues with them. `confirmScreenLines(view)` and `rolesScreenLines(view)` print the confirm screen (semantics §5).
- `createLogger(sink, { level, fields })`, `jsonLines(write)`: structured JSON logs, never `console.log`.
- `PipelineError` (`STAGE_FAILED`, with the stage). `runJob` also throws `JobError` with a `code` (`NO_INPUT`, `INVALID_DRAFT`, `BAD_OPTIONS`, `AWAITING_CONFIRMATION`, `BAD_METRICS`, `UNKNOWN_ROLE`, `UNKNOWN_COLUMN`, `UNKNOWN_BUSINESS_MODEL`).
- `JobManager({ root, deps, model })`: jobs in `<root>/<jobId>/`, run one at a time.
  - `create`, `status`, `wait`, `subscribe` (history, then live), `events`, `metrics` (the confirm screen: metrics, column roles with evidence, table kinds, business model), `confirm` (confirms metrics and roles and resumes, or, with roles only, re-drafts and keeps waiting), `resume`, `report`, `reportHtml`, `ask`, `explain`, `delete`, `list`.
  - Typed `ManagerError` codes: `NOT_FOUND`, `BUSY`, `NOT_READY`, `BAD_REQUEST`, `FINISHED`, `NO_MODEL`. One confirm or resume at a time per job (a second is `BUSY`); `status.json` is replaced atomically, and an unreadable one lists as failed (`UNREADABLE_STATUS`). A finished job's `status.json` also keeps the report's headline and the file names, so a listing does not read reports (jobs finished earlier are read from `report.json`). Upload names are cleaned by one rule (`file-name.ts`: base name, no control characters, at most 255 bytes) that `runJob` also enforces.
  - `preflight(options)` (optional) runs before `create` and `resume`; `options.json` also keeps the `embedder`. One owner per job across processes: `acquireLock(dir)` (`lock.json`, `LOCK_FILE`: pid, host, heartbeat).
- `ENGINE_VERSION`: the version every door reports.
- `askJob(dir, question, model)`: the planner answers from the report and names the report claims each answer rests on. Code copies their citations, and the claims are verified with the report's passes.
- `@agentic-analytics/core/testing` exports `coffeePlanner()`: a scripted FakeModel for coffee-roaster-v1.

## Example

```ts
import { runJob } from "@agentic-analytics/core";
import { transformersEmbedder } from "@agentic-analytics/retrieval";

const out = await runJob(
  { dir: "data/jobs/demo", files, options: { today: "2026-07-01", currency: "USD" } },
  { model, embedder: transformersEmbedder() },
);
// out.report: the verified report; out.htmlPath: report.html; out.run: { ran, resumed, skipped }
```

Demo with the scripted model (no network): `bun run --filter @agentic-analytics/core job:coffee -- --dir data/jobs/coffee-demo`.
