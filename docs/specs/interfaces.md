# Spec: interfaces (the doors)

The core engine is shared: every door calls `@agentic-analytics/core`.

## 1. HTTP API (`apps/server`, Hono + zod-openapi)

| Method | Path | Does |
|---|---|---|
| POST | `/v1/jobs` | multipart `files[]` + `options` JSON (`web`, `objective`, `auto_confirm` (default true; `when_plain` asks only when the files can be read in more than one way, §5), `small_model`, `same_columns` (`add` or `separate`: the answer about files with the same columns, ingestion spec §7a), `numbers_only` (no model is called: every number, driver and chart, written by code; no explanations, recommendations or document evidence, and no follow-up questions), `currency`, `today`). Returns `202 { job_id, status }`. `period` and `grain` overrides are not in v0.1: the period and grain come from the data, and unknown options are refused. |
| GET | `/v1/jobs` | all jobs with their status |
| GET | `/v1/jobs/{id}` | status, current stage, progress %, timings, errors |
| GET | `/v1/jobs/{id}/events` | Server-Sent Events: `stage_started`, `stage_completed`, `progress`, `awaiting_confirmation`, `warning`, `done`, `failed` |
| GET | `/v1/jobs/{id}/metrics` | the confirm screen: drafted metric YAML + plain-language rendering, and from M15 the column roles with their evidence, the table kinds, the business model and the vocabularies (semantics §5; the shape is the `ConfirmView` schema, in `/openapi.json`). `check` holds the same in a person's terms: the files with rows, dates and totals, the money column with its total, the currency, the date, and who bought what with examples; or, first, every reason why files with the same columns may not add up (`may_not_add`); and, when there are any, the files whose sales would not be counted (`not_counted`) |
| POST | `/v1/jobs/{id}/metrics` | with `same_columns: add` or `separate`, the answer about files with the same columns (ingestion §7a): the files are read again with it. With `versions` (`[{ files: [a, b], use }]`), which of two files that tell different sales for the same days is right. With `currency`, the currency of amounts that name none: the metrics are drafted again. Otherwise confirm or edit metrics and roles (YAML body with an optional `roles:` block, metric-layer §1). With `metrics:` the job resumes (`metrics: []` is accepted only when no metric was drafted, semantics §5); with roles only (or a business model) the metrics are drafted again from the new roles and the job keeps waiting (`202` with status `awaiting_confirmation`) |
| GET | `/v1/jobs/{id}/report` | `report.json` (`Accept: application/json`) or `report.html` (`Accept: text/html` or `?format=html`) |
| POST | `/v1/jobs/{id}/ask` | `{ question }` → answer as `Claim[]` with facts and citations (same rules as reports), and `texts`: each claim with its numbers filled in |
| GET | `/v1/jobs/{id}/facts/{factId}` | explain a number: SQL, params, input rows, definition |
| POST | `/v1/jobs/{id}/resume` | continue a failed or interrupted job from its last completed stage |
| POST | `/v1/jobs/{id}/reopen` | asks a finished job's questions again: it waits at the confirm screen, about the files too, and a new report takes the old one's place. Until then `/report` still gives the old one; `/ask` and `/facts` answer 409 `NOT_READY`, since the data it was made from is being read anew. 409 `NOT_READY` for a job without a report |
| DELETE | `/v1/jobs/{id}` | delete job data |
| * | any other `/v1/...` path | 404 `NOT_FOUND` as JSON, never the viewer's page |
| * | `/mcp` | the MCP server over streamable HTTP (§3) |
| GET | `/v1/about` | `ai`: whether a model is connected; `sends_to`: the hosts of the hosted model providers that receive parts of the data, over every role and its fallbacks; empty when the models are local. The page says it under the upload button |
| GET | `/v1/health` | engine, DuckDB, model, search and Docling availability |
| GET | `/openapi.json` | generated spec |

- **Jobs:** every door goes through `JobManager` in `packages/core`. Jobs live in `AA_JOBS_DIR/<jobId>/` and run one at a time. Each job folder keeps `metrics.drafted.json`: the drafted metrics before validation and the validation result (metric-layer §2.6). While a job runs, its workspace is busy: metrics, ask, explain and delete answer `409 BUSY`. This holds across processes: whoever runs, confirms or reads a job holds `lock.json` in its folder (pid, host, heartbeat). A lock whose process is gone or whose heartbeat stopped 2 minutes ago is stale and is taken over; a job left `running` or `queued` with no live lock is shown as `failed` with `INTERRUPTED`. Waiting on a job another process runs follows its status file. A confirm or resume holds the job from its check to the queue, so a second confirm or resume (or a read or delete of that job) in the meantime is `409 BUSY` and a job never runs twice; a confirm or resume during a metrics, ask or explain read is `409 BUSY` too. `status.json` is written to a temporary file and renamed over the old one, so a crash never leaves it half-written; a job whose `status.json` can't be parsed is listed as `failed` with error `UNREADABLE_STATUS` (resume or delete it), and the rest of the listing is unaffected.
- **Model check:** before a job is created or resumed, each role's provider is asked one cheap question (2 s at most). If none of a role's routes would answer, the request fails with 503 `NO_MODEL` and the fix, before any file is read. The scripted demo model skips it. `aa jobs resume` of a finished job is refused: 409 `FINISHED`.
- **Embedder:** each job keeps the embedder it was indexed with in `options.json`, and a resume uses it.
- **Listing:** newest first; each job carries its `files` and, once it has a report, its `headline`.
- **Limits:** bodies of `/mcp` (4 MB), `/v1/jobs/{id}/metrics` (1 MB) and `/ask` (64 KB) over the limit are 413.
- **Events:** the SSE stream sends the job's events so far, then live ones. The event schema also defines `model_usage` (tokens and latency per model call); no stage sends it in v0.1, and the call log (`aa usage`) holds that data instead. It ends on a live `done`, `failed` or `awaiting_confirmation`. While another process runs the job (or a confirm or resume holds it for a moment), the stream stays open and sends the history once it can be read. If the job's events can't be read at all (the job was deleted mid-request), the stream sends one `failed` event with `seq: -1` (the only event not from the job's log; the event schema allows it) and the error code, and ends.
- **Errors:** `{ error: { code, message } }`, with 400 `BAD_REQUEST`, 404 `NOT_FOUND`, 409 `BUSY`/`NOT_READY`/`FINISHED`, 503 `NO_MODEL`, 413 `TOO_LARGE`, and 401 `UNAUTHORIZED`.
- **Roles (M15):** a posted role must be in the vocabulary (semantics §1) and name a column that exists in that table. Otherwise the request is refused with 400 and the code `UNKNOWN_ROLE` or `UNKNOWN_COLUMN`, and nothing is applied. Roles not in the body stay as proposed, with `status: assumed`; every role in the body is confirmed. `role: none` drops a role. The same typed codes cover an unknown table (`UNKNOWN_COLUMN`) and an unknown business model (`UNKNOWN_BUSINESS_MODEL`). Metrics in the same request are not confirmed when a role is refused.
- **Ask:** the answer is claims that went through the report's verifier (agent-and-verifier §7). The planner names the report claims an answer rests on, and code copies their citations.
- **Auth:** none by default (localhost; the Docker port is published on 127.0.0.1). An optional `API_TOKEN` env var enables bearer auth on `/v1/jobs*`, `/v1/about` and `/mcp`. `/v1/health` and `/openapi.json` stay open, but without the token health reports only the engine and DuckDB (no provider, model or service details, and no model call). With no `API_TOKEN` configured (loopback only), health returns the full details. `aa serve` refuses to listen beyond loopback without `API_TOKEN` unless `--allow-no-auth` or `AA_ALLOW_NO_AUTH=1` is given: docker-compose sets `AA_ALLOW_NO_AUTH=1` because it publishes the port on 127.0.0.1 only, and a plain `docker run -p` needs `API_TOKEN`. The Host/Origin guard stops DNS rebinding in browsers; it is not access control. An unexpected error returns a generic 500 message; the details go to the server log. Refusals keep their status (413 for an upload over the limit, 415, 400). `report.html` is served with `Content-Security-Policy: sandbox allow-scripts allow-modals` (`allow-modals` lets its Print button open the print window), since it holds untrusted text on the origin where the viewer keeps its token.
- **Hosts:** every route refuses (403 `FORBIDDEN_HOST`) a request whose `Host` or `Origin` names a host other than localhost, 127.0.0.1, ::1, the `--host` given, or `AA_ALLOWED_HOSTS`. A web page that DNS-rebinds its name to 127.0.0.1 therefore can't read jobs or call `/mcp`, token or not. A request that writes must also come from the server's own origin, port included, or from a host in `AA_ALLOWED_HOSTS`: another local program's page can't start or resume a job. The viewer's pages can't be shown in a frame (`frame-ancestors 'none'`).
- **Uploads:** file names keep their base name only, without control characters (NUL included), and at most 255 UTF-8 bytes, shortened before the extension. `.`, `..` and empty names become `file-<n>`, and a duplicate gets ` (2)`, so no upload overwrites another. A job that can't be written is removed again, so no folder without `status.json` is left behind. `runJob` refuses any name this rule would change (`BAD_INPUT`). Option `today` must be a calendar date (`2026-02-30` is a 400), as must `--today` on the CLI. MCP `analyze_files` skips symlinks and reads at most 500 files.
- **Defaults:** option defaults (small-model mode from the planner's model profile) are applied by the job manager, so every door runs the same job for the same files.
- **CORS:** off by default.

## 2. CLI (`apps/cli`, citty)

The binary is `agentic-analytics`, with the short alias `aa`.

| Command | Does |
|---|---|
| `aa analyze <path...> [--web] [--objective "..."] [--yes] [--small-model] [--same-columns add|separate] [--numbers-only] [--out dir] [--open]` | Runs a full job locally (no server needed). Shows a live stage view and an interactive review of the column roles and metrics on one screen (metric-layer §3): one question for all roles (accept, edit one by one, or leave as assumptions), one for the business model, then each metric, then writes the report into `<out>/agentic-analytics/`. `--yes` keeps every role and metric as an assumption. A long option needs two dashes: `-yes` is refused as unknown, with `--yes` suggested. `analyze`, `run` and `metrics` also take `--currency <ISO 4217>` and `--today YYYY-MM-DD` (§1 Uploads); `analyze` and `run` exit 0 on success, 1 on failure and **2 when the job finished but read no numbers** (`report.summary.no_numbers`; the summary says why and names what was read; `jobs resume` exits 0 for any job that finishes, so a script checks `summary.no_numbers` there); `analyze`, `run`, `serve`, `mcp` and `jobs resume` take `--embedder hash` (the offline embedder), and `analyze`, `run` and `serve` take `--log` (structured logs to stderr). |
| `aa ask <jobId> "question"` | Asks a follow-up question |
| `aa explain <jobId> <factId>` | Shows the computation behind a number |
| `aa start [--port 8080] [--no-browser]` | Starts the page on 127.0.0.1, on the first free of ten ports, and opens it in the default browser; opens the page already running when one of the same version is. What the standalone binary does when started with no command |
| `aa serve [--port 8080] [--host 127.0.0.1] [--allow-no-auth]` | Starts the HTTP API (a non-loopback `--host` needs `API_TOKEN` or `--allow-no-auth`, §1 Auth) |
| `aa mcp` | Starts the MCP server on stdio |
| *(every command)* | An ordinary mistake (missing file, unknown job or option, bad value) prints one line and exits 1, with the closest valid option named; `AA_DEBUG=1` adds the stack. `--currency` must be three letters. `aa --version` prints the engine version. `analyze` ends by saying how many findings are shown and numbers checked, the job id, and the `ask` and `explain` commands to run next |
| `aa doctor` | Checks Node, DuckDB, model providers, SearXNG and Docling; calls each role's model (planner, extractor, judge) once; `--models` lists every reachable provider's model ids; prints fixes |
| `aa eval [--suite smoke\|full\|heldout\|real\|golden] [--model baseline\|configured\|<provider:model>]` | Runs the eval suites and updates `evals/RESULTS.md` (`heldout`: the held-out generated set, release runs only; `golden`: the real datasets' golden sets, `--dataset`, `--split dev\|heldout`). Also `--models a,b` (one row each), `--repeat N` (agreement across runs, cache off), `--passes N` (carry a long run over nights), `--no-cache`, `--keep-reports <dir>`, `--replay-drafts <dir>` (EVALS.md §3) |
| `aa eval --suite roles [--only generated\|real\|<id,…>]` | M15: scores the role detector against `evals/roles/labels.yaml` (accuracy §11); no model (`bun run eval:roles`); the model tie-break's own measurement comes with the nightly slot |
| `aa eval --suite smoke\|full [--label "<name>"] [--note "<text>"] [--only <id,…> --results-dir <dir>]` | `--label` names the run's model row and results file (a self-hosted run, e.g. the Kaggle vLLM notebook); `--note` is shown above its table; `--only` runs some datasets (a chunk; its `--results-dir` must be outside `evals/results`), joined with `bun run eval:merge` (EVALS.md §3) |
| `aa eval --suite real --answers <dir> [--data <dir>] [--results-dir <dir>]` | The real-data checks on your own files and answer files; results to `./eval-results` by default (EVALS.md §3) |
| `aa jobs ls\|rm\|resume` | Manages jobs. `ls`: newest first with status, age, files and headline. `resume <id> [--out dir]`: continues a stopped job, opens the review for one waiting for it, and says so for a finished one |
| `aa metrics <path...> [--yes] [--save file] [--metrics file]` | Drafts, validates and confirms metric definitions for files and shows their SQL and values, without a report (M4) |
| `aa usage [--day YYYY-MM-DD] [--log file] [--json]` | Model calls, tokens and latency per day from the call log (`data/logs/model-calls.jsonl`; M14a) |
| `aa run <path...>` / `aa run --resume <dir>` | A job in an explicit folder, without the job manager (M7; kept for scripts) |

## 3. MCP server (`apps/mcp`, official SDK; stdio + streamable HTTP)

| Tool | Input | Output |
|---|---|---|
| `analyze_files` | local file or folder paths, options | `job_id` + status; with `wait: true`, returns the report summary (or the metrics to confirm) |
| `get_report` | `job_id`, `format: summary\|json` | report |
| `confirm_metrics` | `job_id`, YAML (metrics, and from M15 an optional `roles:` block; validated as in §1) | status; for a roles-only body, the new screen (the job keeps waiting) |
| `ask_report` | `job_id`, question | claims with citations |
| `explain_number` | `job_id`, `fact_id` | computation |

Resources: `report://{job_id}` (JSON), `report-html://{job_id}`.

Tool descriptions must tell the calling model that numbers in results are verified and must be quoted, never recalculated.

The MCP server runs in the engine's process, either through `aa mcp` (stdio) or at `/mcp` in `aa serve` (stateless streamable HTTP). Over stdio it reads local paths. Over HTTP, `analyze_files` reads only inside the folders in `AA_MCP_ROOTS` (comma-separated; checked after resolving symlinks), and none by default: an HTTP caller uploads through `POST /v1/jobs` instead. One call reads at most 100 paths, 500 files and 200 MB. Only typed errors (not found, busy, path not allowed, limits) carry their message to the caller; others are logged and answered with a generic message. Uploading by URL to a remote API is not in v0.1; a remote client uses the HTTP API instead.

## 4. Telegram demo (`apps/telegram`, grammY)

- **Flow:**
  1. The user sends files, then a question (used as the objective) or `/analyze`; a caption on a file starts the job with the caption as the question.
  2. The bot calls the API with `auto_confirm=true` and streams stage updates by editing one message.
  3. It replies with the headline, the top 3 findings, the top 2 recommendations, `report.html` as a document, and a "metrics and column roles were assumed" notice.
- **Setup:** the token comes from `TELEGRAM_BOT_TOKEN` (free from @BotFather). Long polling is used by default, so no public URL is needed.

## 5. Viewer (`apps/viewer`, Vite + React)

- **Pages:** an upload page (asks before the analysis unless the files are plain, below; a made-up sample file for a first look; one line on where the data goes, from `/v1/about`), a live job progress view, the check step, and the report. The check step asks three things in the person's words, each already answered by the engine: which column is the money (with its total), the currency when the file doesn't say it, and which columns say who bought and what (with examples). A changed answer is sent at once and the metrics are drafted again. Agreeing confirms the metrics and only the roles that were shown; every other role stays an assumption. Files with the same columns that may not add up are asked about first, alone. Under “Advanced” is the whole form (M15): a role table with a select per role and its evidence, the table kinds, the business model, “Update the drafts” and “Confirm and continue”.
- **When nothing is asked** (`auto_confirm: "when_plain"`, `packages/core/src/plain.ts`). The check step is left out only when all of these hold; one doubt is enough to ask:
  - there is one sales table, and every file with its columns was added to it, with no day in two files, no column read under another name and nothing held back or set aside;
  - the amount, the date, the customer and the product are one column each, named by their own header, not guessed from values or by a model;
  - no other column may be the money: a cost, a tax or a profit named by its header is fine, a second amount or an unnamed number is not;
  - no quality issue is open, except a file sent twice and dates whose order other dates decided;
  - no row is left out as returned or cancelled, and at most a tenth of the rows name no customer or no product;
  - every row has a date and an amount, and quantity × price gives the amount on 95% of the rows when the file has all three;
  - each file added up on its own comes to the table's total.

  A finished report can always be changed: “Change what was counted” says that a new report will take this one's place, then opens the check step again (`/reopen`), with the earlier report to open or download until the new one is ready.
- **Two files for the same days** that differ (a corrected export beside the old one) are asked about first: “Which file is right?”, with each file's rows and total for those days.
- **Job page:** a finished job shows its report first; the stages move under “How it was made”. Skipped stages are marked; each stage says its state in words and the current one is announced (`role="status"`). A stopped job can be resumed or deleted; a queued one says it is waiting its turn and offers neither a resume nor the old failure; a finished one offers the report in a new tab or as a download, and an ask box over `/ask`. Files can be dropped on the upload box.
- **Hosting:** the viewer is built with Vite into `apps/viewer/dist` and served by `aa serve` at `/` (client routes fall back to `index.html`). Without a build, `/` says how to build it. The standalone binary carries the build inside itself.
