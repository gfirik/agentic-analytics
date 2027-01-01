# agentic-analytics

**Drop in your monthly sales files and see what changed, who moved it and whom to call. Free, open source, on your own computer.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/hero-dark.svg">
  <img alt="Business files flow into three lanes (tables via SQL, documents via retrieval, a sanitized web lane), then to an analyst, then to a verifier that recomputes every number and checks every citation, then to a cited report." src="docs/assets/readme/hero-light.svg" width="100%">
</picture>

## Download and open it

One file, nothing else to install, no account. It runs on your computer and opens a page in your browser, where you drop your sales files.

| Your computer | Download | Open it |
|---|---|---|
| Windows | [aa-windows-x64.exe](https://github.com/gfirik/agentic-analytics/releases/latest/download/aa-windows-x64.exe) | If Edge holds the download back, press **…** beside it, then **Keep**, **Show more**, **Keep anyway**. Double-click the file. If Windows says it protected your PC, press **More info**, then **Run anyway**. |
| Mac (Apple chip) | [aa-macos-arm64](https://github.com/gfirik/agentic-analytics/releases/latest/download/aa-macos-arm64) | In Terminal, once: `cd ~/Downloads && chmod +x aa-macos-arm64 && xattr -d com.apple.quarantine aa-macos-arm64`. Then double-click it. |
| Linux | [aa-linux-x64](https://github.com/gfirik/agentic-analytics/releases/latest/download/aa-linux-x64) or [aa-linux-arm64](https://github.com/gfirik/agentic-analytics/releases/latest/download/aa-linux-arm64) | In a terminal: `chmod +x aa-linux-x64 && ./aa-linux-x64`. |

The warnings come up because the file isn't signed yet. `SHA256SUMS` beside each [release](https://github.com/gfirik/agentic-analytics/releases) lets you check that you got the same file.

1. **Drop your sales files on the page**: Excel, CSV or a sales report from 1C, one file or one for each month.
2. **Answer up to three questions**, only when something isn't clear: which column is the money, in which currency, and who bought what.
3. **Read the report**: what you sold, what changed since last month, who and what moved it, and which customers to call. Click any number to see the rows it came from.
4. **Next month**: keep your monthly files in one folder, open the program again and drop them all, old and new. The same sales in two files count once.

No AI model is needed for this. With one connected, free or on your own computer, it also reads your PDF, Word and email files to find reasons and gives advice: see [running it free](https://gfirik.github.io/agentic-analytics/models/running-free/).

## What it does

Give it a business's tidy tables (CSV or Excel), with PDFs, Word documents and emails as supporting evidence. It returns a report on what changed, why it changed, where the data is wrong, and what to do next.

- **Every number** is computed by SQL in DuckDB and recomputed by a verifier before the report ships. The model never does arithmetic.
- **Every claim** links to the exact row, cell, page or URL it came from.

It can run **fully locally, at $0**: models through Ollama, and web search through self-hosted SearXNG. A free online model such as Groq works too, but then names, amounts and parts of documents go to that service. There's no telemetry.

<!-- status:start -->
> **Status: v0.2, early.** What is proven so far:
>
> - **Real public data:** 18 of 20 checks pass on 4 public datasets, each expected answer set by SQL written separately ([details](#real-public-data)).
> - **A free real model:** qwen/qwen3.8-27b planner, gpt-oss-120b extractor, gpt-oss-20b judge (Groq free tier) finished 3 of 3 smoke jobs, every number recomputed before shipping, and 100% citation precision ([details](#real-model-runs)).
> - **Every report is verified:** before a report ships, the verifier recomputes every number and checks every citation. 1,878 tests run with no model or key.
>
> 30 generated businesses with planted events are the regression check, run fresh within the free tier's daily quota (a rotating eighth each night, all of them over eight nights); the latest published run is in [Real-model runs](#real-model-runs), shown as it is. Plans: [docs/ROADMAP.md](docs/ROADMAP.md).
<!-- status:end -->

![A scripted, deterministic run of `aa analyze examples/coffee-roaster --open`: live stages, the summary, then the report opening and a citation click highlighting the source rows.](docs/assets/readme/demo.gif)

<sub>Scripted, deterministic run (`AA_DEMO_MODEL=scripted`, no LLM), recorded from `examples/coffee-roaster` by `scripts/readme-assets/demo.sh`.</sub>

## What files work

- **Numbers come from tables:** CSV, TSV or Excel with one row for each sale or each period, a date and an amount. Months across the columns work, and so do the sales reports 1C saves: gross profit, sales with documents, the universal report. A header the engine doesn't know is asked about.
- **Documents are evidence:** text PDFs, Word, email, TXT and Markdown are searched and quoted, never read as numbers.
- **Not read yet:** years as columns and portal exports with code and name columns, counts-only tables with no money column, gzip or zip archives, files over the size limit, portal PDFs that hold no statements, HTML filings and JSON data dumps, and scanned PDFs without the Docling container.
- **Recommendations are suggestions.** The numbers and citations are reliable, but the recommendations are weak: treat them as suggestions. In the real-data backtest, 1 of the 5 recommendations that came out was partly borne out the next year and 4 were wrong ([data/backtests/REPORT.md](data/backtests/REPORT.md)).
- **A report without dates** can't show what changed: export one file for each month, or the list of sales.
- **When nothing can be read,** the report says "No numbers could be read from these files" with the reason, and `aa analyze` exits with code 2.

Details and the header words: [Which files work](https://gfirik.github.io/agentic-analytics/start/which-files/).

## From code

For developers, and for Docker. You need [Bun](https://bun.sh) and Node 22.

```bash
git clone https://github.com/gfirik/agentic-analytics && cd agentic-analytics
bun install
bun run aa doctor                 # what this machine has: Node, DuckDB, models, SearXNG

# No model yet: every number, driver and chart, without explanations or advice
bun run aa analyze examples/coffee-roaster --yes --currency USD --today 2026-07-01 --numbers-only --open

# With a model: local Ollama…
ollama pull qwen3.5:9b
# …or a free hosted endpoint (put the key in .env, never in a command you share)
cp .env.example .env              # then set GROQ_API_KEY and PLANNER_MODEL=openai-compatible:groq:qwen/qwen3.8-27b

bun run aa analyze examples/coffee-roaster --yes --currency USD --today 2026-07-01 --small-model --embedder hash --open
```

- `--embedder hash` skips the 1 GB embedding-model download for a first run. Drop it for better document search.
- `--yes` keeps the drafted metric definitions as assumptions. Without it you review them first.
- The page: `bun run --filter @agentic-analytics/viewer build` once, then `bun run aa serve` and open `http://127.0.0.1:8080`.
- Docker: `docker compose up` starts the page, the API and MCP on `http://127.0.0.1:8080`.

Full guide: [the docs site](https://gfirik.github.io/agentic-analytics/start/quickstart/).

## What it fixes

<!-- table:problems:start -->
| Problem | Typical AI analyst | agentic-analytics |
|---|---|---|
| **Confidently wrong numbers** | The model does arithmetic in its head; reviews of AI data tools cite figures that were simply wrong. | The model never computes. DuckDB runs the SQL, and a verifier recomputes every number before the report ships. [How →](https://gfirik.github.io/agentic-analytics/how-it-works/verifier/) |
| **Spreadsheets treated as text** | Excel files are chunked like documents, so totals and trends are invented. | Tidy tables are loaded as real tables, also from sheets with titles, merged headers or several tables (tested on fixtures). Text gets search, numbers get SQL. [How →](https://gfirik.github.io/agentic-analytics/how-it-works/ingest/) |
| **No way to check a claim** | Answers arrive as prose with no source. | Every claim carries a row, cell, page or URL, clickable in the HTML report. [How →](https://gfirik.github.io/agentic-analytics/reference/report-schema/) |
| **Advice with no basis** | “Consider improving marketing.” | Recommendations cite verified findings, carry an impact range and confidence, and name the metric and date that will judge them. [How →](https://gfirik.github.io/agentic-analytics/how-it-works/decide/) |
| **Tables, documents and the web never meet** | Text-to-SQL tools ignore documents; research agents ignore your numbers. | One analysis joins three lanes; outside sources are always labelled External and can never replace your numbers. [How →](https://gfirik.github.io/agentic-analytics/how-it-works/documents/) |
| **Business data leaves the building** | Hosted tools upload your files to a vendor. | Self-hosted, works fully offline with Ollama, no telemetry; web queries are sanitized of names and numbers. [How →](https://gfirik.github.io/agentic-analytics/how-it-works/web/) |
| **Hard to plug into a real system** | Chat UIs only. | A typed JSON report schema, an HTTP API, an MCP server, a CLI and a Telegram demo over one engine. [How →](https://gfirik.github.io/agentic-analytics/use-it/http-api/) |
| **Correct math on the wrong thing** | The model measures a nearby metric, the wrong period, or gross where you meant net. | Metric definitions are drafted, shown in plain words and confirmed; the verifier checks every number against its definition. [How →](https://gfirik.github.io/agentic-analytics/how-it-works/metrics/) |
| **Instructions hidden in your files** | A line in a PDF or a spreadsheet cell can steer the model or leak data. | Untrusted text is screened and read only by a quarantined extractor with no tools; a 23-fixture injection suite runs in CI. [How →](https://gfirik.github.io/agentic-analytics/how-it-works/security/) |
<!-- table:problems:end -->

## How it works

<!-- diagram:pipeline-gif:start -->
<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/assets/readme/pipeline-dark.png">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/readme/pipeline-light.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/pipeline-dark.gif">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme/pipeline-light.gif">
  <img alt="Animated pipeline on examples/coffee-roaster (a real engine run, scripted planner, no LLM; its stages follow the run's 31-event log): email-0412.eml, ops-notes.docx, price-list.pdf, sales-2026.xlsx flow in; profiling finds 3 tables and 9 document sections; the Revenue metric is defined in plain words; DuckDB SQL computes Revenue $44,100 in 2026-03 and $36,200 in 2026-04, −17.9% (fact N32); the driver is wholesale (−$8,500, 108% of the drop); email-0412.eml from Purchasing, Hotel Group is cited: “After the new price list we are pausing our standing order while we compare suppliers.”; a web benchmark is cited and labelled External; the verifier runs V1–V8 and recomputes 325 numbers with 0 mismatches; the report's top-ranked action: Offer wholesale accounts a volume-tier discount to win back paused standing orders (+$3,995 to +$7,191, next quarter)." src="docs/assets/readme/pipeline-light.png" width="100%">
</picture>

<sub>One real engine run on `examples/coffee-roaster` with the scripted planner (no LLM) and an offline web fixture: every number on screen comes from that run: facts are shown with their ids, counts come from the report and the verifier's check table, and the stages follow its event log. Recorded by `scripts/readme-assets/pipeline-gif.ts` from the same animation as the docs site.</sub>
<!-- diagram:pipeline-gif:end -->

1. **Ingest and profile.** Tables are detected inside spreadsheets with titles, notes, merged headers or several tables on one sheet (tested on fixtures). Documents are parsed into sections. Data-quality problems become findings of their own.
2. **Metric layer.** Definitions are drafted (what "revenue" means, the grain, the currency, the filters), shown in plain words, and confirmed or kept as flagged assumptions.
3. **Analyze.** SQL insight templates find the changes. Decompositions (contribution, price–volume–mix, rate vs mix) split each change into drivers.
4. **Explain.** Drivers are matched to events quoted from your documents and to labelled outside benchmarks. Each "why" is graded: observed, correlated or document-supported.
5. **Decide.** Recommendations cite verified findings and carry an impact range computed in code, a confidence level and a dated check.
6. **Verify.** Every number is recomputed, headline metrics are re-derived another way, and every citation is checked. Anything that fails is dropped or downgraded before the report ships.

<details><summary>The packages</summary>

<!-- diagram:architecture:start -->
```mermaid
flowchart TB
  subgraph Doors
    CLI[apps/cli]
    API[apps/server · Hono]
    MCP[apps/mcp]
    TG[apps/telegram · grammY]
    VIEW[apps/viewer · Vite+React]
  end
  subgraph Engine["packages/* (the engine)"]
    CORE[core · pipeline state machine, jobs, events]
    SCHEMA[schema · Zod contracts]
    INGEST[ingest]
    PROFILE[profile]
    METRICS[metrics]
    ANALYSIS[analysis]
    RETRIEVAL[retrieval]
    WEB[web]
    AGENT[agent]
    VERIFY[verify]
    REPORT[report]
    MODELS[models · ModelClient over AI SDK]
    STORE[store · DuckDB workspace]
  end
  CLI --> CORE
  API --> CORE
  MCP --> API
  TG --> API
  VIEW --> API
  CORE --> INGEST & PROFILE & METRICS & ANALYSIS & RETRIEVAL & WEB & AGENT & VERIFY & REPORT
  INGEST & PROFILE & METRICS & ANALYSIS & RETRIEVAL & VERIFY --> STORE
  AGENT & METRICS & WEB & VERIFY & RETRIEVAL --> MODELS
```
<!-- diagram:architecture:end -->

</details>

<details><summary>The pipeline, stage by stage</summary>

<!-- diagram:pipeline:start -->
```mermaid
stateDiagram-v2
  [*] --> INGEST
  INGEST --> PROFILE
  PROFILE --> METRICS_DRAFT
  METRICS_DRAFT --> AWAIT_CONFIRM: interactive
  METRICS_DRAFT --> MEASURE: --yes (assumptions flagged)
  AWAIT_CONFIRM --> MEASURE: user confirms/edits
  MEASURE --> DETECT
  DETECT --> DECOMPOSE
  DECOMPOSE --> INDEX_DOCS
  INDEX_DOCS --> WEB_CONTEXT: web enabled
  INDEX_DOCS --> EXPLAIN: web disabled
  WEB_CONTEXT --> EXPLAIN
  EXPLAIN --> DECIDE
  DECIDE --> VERIFY
  VERIFY --> RENDER
  RENDER --> [*]
```
<!-- diagram:pipeline:end -->

</details>

## Use it four ways

| Door | Example |
|---|---|
| CLI | `aa analyze ./q2-exports --open` · `aa ask <job> "why did refunds rise?"` · `aa explain <job> N12` |
| HTTP API | `aa serve` → `POST /v1/jobs` with files, SSE progress, `GET /v1/jobs/{id}/report` (OpenAPI at `/openapi.json`) |
| MCP server | `aa mcp`: Claude Desktop, Cursor or any agent calls `analyze_files` and gets the verified report back |
| Telegram demo | Send files to your bot and get the summary and `report.html` back |

## Results

### Real public data

The engine on four public datasets with their real mess left in: a UK online retailer's invoice lines (UCI Online Retail II, every 10th invoice: 105,797 lines), New Zealand's official monthly card spending by industry (Stats NZ, the published CSV rows unchanged), a US county's monthly warehouse and retail sales by item (Montgomery County, Maryland, 2017–2020: 307,645 rows, with the year and month in separate columns) and two Portuguese hotels' bookings (*Data in Brief* hotel booking demand, 119,390 bookings, cancellations included). The checks ask whether the job finishes, whether cancellations, missing customer IDs, negative quantities, suppressed values and an extreme rate are reported, whether the seasonal peak lands in the right month, and whether a part-month or a regular seasonal fall (January for card spending, November for hotel bookings) is kept out of the findings. Every expected answer is established with SQL on the data, never taken from the engine's output. Failed checks are shown; they are known gaps. How to run it: [evals/real/README.md](evals/real/README.md).

<!-- table:real-data:start -->
18 of 20 checks pass (offline baseline, no language model, 2026-12-31). Each check reads only report.json; its expected numbers come from SQL in [evals/real/answers](evals/real/answers).

| Dataset | Check | Result |
|---|---|---|
| Hotel booking demand datasets | The job completes on 119,390 bookings with the published padding and "NULL" text left in | pass |
| Hotel booking demand datasets | Every number re-computes (no mismatch, re-derivation mismatch or definition violation) | pass |
| Hotel booking demand datasets | The summer peak: August is the top month of room revenue in 2015, 2016 and 2017 (G2) | pass |
| Hotel booking demand datasets | The autumn fall is not reported as news: bookings in November are below October in both years (G2) | **fail** |
| Hotel booking demand datasets | Missing values: Children is NA in 4 bookings (G1) | pass |
| Hotel booking demand datasets | The extreme ADR: 5,400 in one city-hotel booking against a median of 99.9 (G1), a likely decimal-point slip | **fail** |
| Warehouse and Retail Sales (Montgomery County, Maryland), 2017–2020 | The job completes on a file with a split year and month and three money-like measures | pass |
| Warehouse and Retail Sales (Montgomery County, Maryland), 2017–2020 | Every number re-computes (no mismatch, re-derivation mismatch or definition violation) | pass |
| Electronic card transactions, September 2026 | The job completes on the official CSV layout (Period as year.month, e.g. 2002.10) | pass |
| Electronic card transactions, September 2026 | Every number re-computes (no mismatch, re-derivation mismatch or definition violation) | pass |
| Electronic card transactions, September 2026 | The December peak: December is the top month of 2023, 2024 and 2025 (G1) | pass |
| Electronic card transactions, September 2026 | The regular January fall is not reported as news (G4: January is below December in 24 of 24 years) | pass |
| Electronic card transactions, September 2026 | Suppressed values: Data_value is blank for 2000-01 to 2002-09 (G3: 264 lines) | pass |
| Online Retail II | The job completes on a real 105,797-line file | pass |
| Online Retail II | Every number re-computes (no mismatch, re-derivation mismatch or definition violation) | pass |
| Online Retail II | Cancellations: invoice numbers starting with C (G1: 2,089 lines, 816 invoices) | pass |
| Online Retail II | Negative quantities (G1: 2,431 lines) | pass |
| Online Retail II | Missing customer IDs (G1: 21,051 lines) | pass |
| Online Retail II | The Nov–Dec peak: November is the top month of 2010 and 2011 (G2) | pass |
| Online Retail II | No finding about December 2011, a partial month (G3: the data ends 2011-12-09) | pass |

- Hotel booking demand datasets (Data in Brief (Elsevier), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)): Antonio, N., de Almeida, A., & Nunes, L. (2019). Hotel booking demand datasets. Data in Brief, 22, 41–49. https://doi.org/10.1016/j.dib.2018.11.126.
- Warehouse and Retail Sales (Montgomery County, Maryland), 2017–2020 (Montgomery County, MD (Department of Liquor Control, on data.montgomerycountymd.gov), Public domain): Source: Montgomery County, MD. Warehouse and Retail Sales, data.montgomerycountymd.gov/d/v76h-r7br (Public Domain).
- Electronic card transactions, September 2026 (Stats NZ (Tatauranga Aotearoa), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)): This work is based on Stats NZ's data (Electronic card transactions: September 2026) which are licensed by Stats NZ for reuse under the Creative Commons Attribution 4.0 International licence.
- Online Retail II (UCI Machine Learning Repository, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)): Chen, D. (2012). Online Retail II [Dataset]. UCI Machine Learning Repository. https://doi.org/10.24432/C5CG6D.
<!-- table:real-data:end -->

### Real-model runs

Free models on generated businesses with planted events, distractors and data-quality issues, scored against an answer key. The smoke suite (3 businesses) is the quick check of a model; the full suite (30 businesses) is the nightly regression check: each run takes up to two nights within the free tier's daily quota (the second night runs only the businesses the first night's quota stopped) and is published in a PR, so the latest published run is partial only if businesses are still unfinished after the second night. A run whose second night hasn't run yet is not in this table; [evals/RESULTS.md](evals/RESULTS.md) lists it. The table shows real models only; the scripted baseline that checks the harness is in [evals/RESULTS.md](evals/RESULTS.md).

<!-- table:evals:start -->
| Model | Suite | Jobs completed | Planted recall@5 | Driver accuracy | Number mismatches | Citation precision | Cost / time | Hardware | Date |
|---|---|---|---|---|---|---|---|---|---|
| groq:qwen/qwen3.8-27b planner, gpt-oss-120b extractor, gpt-oss-20b judge (small-model mode) | smoke (3) | 100% | 80% | 100% | 0 | 100% | 1 min, 98k tokens | Groq free tier (hosted) | 2026-10-16 |
| groq:openai/gpt-oss-120b (small-model mode) | smoke (3), **partial: 1 of 3 jobs finished** | 33% | 0% | n/a | 0 | n/a | 3 min, 31k tokens | Groq free tier (hosted) | 2026-10-16 |
| groq:openai/gpt-oss-20b (small-model mode) | smoke (3), **partial: 1 of 3 jobs finished** | 33% | 0% | 0% | 0 | 100% | 12 min, 91k tokens | Groq free tier (hosted) | 2026-10-16 |
| groq:qwen/qwen3.8-27b (small-model mode) | smoke (3) | 100% | 0% | 0% | 0 | 100% | 20 min, 101k tokens | Groq free tier (hosted) | 2026-10-16 |
| groq:qwen/qwen3.8-27b planner, gpt-oss-120b extractor, gpt-oss-20b judge (small-model mode) | full (30), **partial: 8 of 30 jobs finished** | 27% | 20% | 100% | 0 | 100% | 15 min, 489k tokens | Groq free tier (hosted) | 2026-10-17 |
| configured (small-model mode) | full (30), **partial: 21 of 30 jobs finished** | 70% | 48% | 100% | 0 | 100% | 34 min, 801k tokens | hosted | 2026-10-19 |
| groq:qwen/qwen3.8-27b planner, gpt-oss-120b extractor, gpt-oss-20b judge (small-model mode) | full (30) | 100% | 68% | 100% | 0 | 100% | 28 min, 1008k tokens | Groq free tier (hosted) | 2026-10-21 |
| groq:qwen/qwen3.8-27b planner, gpt-oss-120b extractor, gpt-oss-20b judge (small-model mode) | full (30), **partial: 28 of 30 jobs finished** | 93% | 84% | 100% | 0 | 99% | 54 min, 1051k tokens | Groq free tier (hosted) | 2026-10-23 |
<!-- table:evals:end -->

The 2026-10-21 full row is the *before* of M14a: the engine before its fixes (#44–#49), scored before code-quality fix 9. The 2026-10-23 full row is the *after*: the same Groq roles on the fixed engine over two nights, with planted recall@5 at 84% against 68% before; 2 of 30 jobs didn't finish (one hit the planner's daily rate limit, one failed output validation) and count as misses. The "planner, extractor, judge" smoke row and the 2026-10-19 "configured" row (the same Groq roles; kept as history, partial) ran the M13a engine; the three single-model smoke rows predate it. Partial runs count unfinished jobs as misses. Details and caveats: [evals/RESULTS.md](evals/RESULTS.md).

## Stack

TypeScript on Node 22, Hono, and DuckDB for all SQL and all search (full-text and vector), in one file per job. The model layer is the Vercel AI SDK with Ollama and OpenAI-compatible free endpoints. Embeddings and reranking run in-process. Docling is optional for hard PDFs. Bun is the package manager. The reasoning behind each choice is in [docs/DECISIONS.md](docs/DECISIONS.md).

```bash
bun install && bun run check   # lint, types, unit tests, schema drift, README drift: no model or key needed
```

## Documentation

| Doc | What it covers |
|---|---|
| [Docs site](https://gfirik.github.io/agentic-analytics/) | Quickstart, how each stage works (with visual explainers), the doors, reference |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Packages, data flow, diagrams |
| [docs/specs/](docs/specs) | Detailed specs for every subsystem |
| [docs/EVALS.md](docs/EVALS.md) · [evals/RESULTS.md](evals/RESULTS.md) | How quality is measured, and the latest results |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Milestones and what's next |
| [CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) | How to contribute; how to report a vulnerability |
| [AGENTS.md](AGENTS.md) | Rules for AI coding agents working in this repo |

## License

Apache-2.0. Built by [fhsystems](https://fhsystems.dev).
