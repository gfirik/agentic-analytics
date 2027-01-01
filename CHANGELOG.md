# Changelog

## v0.2.0 (2027-01-01)

Ready to install and use: one download that opens in the browser, monthly files and 1C reports read as they are, and a full report without an AI model.

- **Without an AI model.**
  - `--numbers-only` (`numbers_only` in the API and MCP) makes the report with no model: every number, driver and chart, no explanations, recommendations or documents. The viewer offers it when no model is connected.
  - Documents and emails work again inside `aa serve` and Docker: the document model could never be downloaded there.
- **Reading files.**
  - Reports as 1C saves them: customer, document and product under each other, sales with documents, the universal report, the account card, months across, and a month named only in the title.
  - The same sales in two files count once. A corrected file beside the old one is asked about. A column renamed from one month to the next, and one customer's spellings, are read as one, and the report says so.
  - A currency column gives amounts their currency. With several, only the most common is counted and the report says what was left out.
  - Headers that say nothing ("F2"): the amount is found from the figures, and a connected AI may suggest the customer and product from the headers and the shape of three values. It never sees a name or an amount, code checks its answer, and you are always asked.
  - Months or quarters across the columns become one row per period, with the 1C-style nested rows split.
  - Total and subtotal rows are told apart from customers and payments named "Total …".
  - Number styles are decided per column and then per table; a column that could be read two ways says so.
  - Headers and month names in Indonesian, Spanish, Portuguese, French, German, Italian and Turkish.
  - A day, month and year in separate columns are one date. Unit sales are units, not money.
  - A group that is new since the compared month is no longer said to have sold "nothing before".
  - Several files with the same columns (a file a month) are added together when nothing speaks against it, and each number still cites its file. When they may not add up (a month in two files, running totals, another unit), nothing is measured and the report asks; `--same-columns add` or `separate` answers.
  - More encodings, ids longer than 15 digits kept as text, bounds against files made to exhaust memory.
- **Analysis.**
  - A lasting change is dated to a period that carried it, not to a nearly flat one beside it.
  - A customer who used to buy and has stopped is named, with what they spent last; a slow buyer is not called lost.
  - A trend is told from its first period to its last, not as a slope; the report opens with the amounts.
  - The largest fall of a customer and of a product is always named, and a new customer no longer opens the list in a month that fell.
  - A count that moves by no more than chance (12 customers to 10), or a level that comes back, is no longer reported as a change.
  - Year-ago comparisons follow the calendar; findings state the change on last year too.
  - A level shift must beat a straight line and be more than one spike; a spike that comes back is said to be a one-off.
  - Large dimensions are narrowed to the members that moved most instead of skipped.
- **Report.**
  - A new look, one light theme, in the app and the report.
  - Opens with the total, what changed since the month before, who and what moved it, and whom to call. With several files it shows what was counted from each, and names missing months.
  - Tiles with a sparkline per metric, a trend chart per finding with last year behind it, driver bars and class shares.
  - Opens with the answer and its amounts, in plain words and dates (Nov 2025, not 2025-11), one column, with the source panel shown when a number is clicked. Trend charts start at zero.
  - The largest customers and products are named with their amount and share.
  - Findings come first. Phone, print and keyboard use.
- **Verifier.**
  - Number words, wrong directions, wrong periods and swapped before and after are refused.
  - Titles and headlines may say only what the finding measured or a quote states; otherwise code writes them.
  - A sentence nothing could judge is replaced by its quotation.
- **Doors.**
  - The download carries the page: open it with no command and it starts on this computer and opens in your browser (`aa start`). It keeps its jobs in one per-user folder.
  - Docker: reaches Ollama by its service name, keeps logs and downloaded models in `./data`, writes files as you instead of root, and comes back after a reboot.
  - The viewer is redrawn: one place to drop files, a progress bar, and the finished report in the whole window. It says before the start when no AI model is connected.
  - Files that can be read in only one way need no questions; “Change what was counted” opens them later.
  - Otherwise the viewer asks three plain questions before the analysis (which column is the money, in which currency, who bought what) instead of showing roles and YAML, which move under "Advanced". It has a sample file and says where the data goes.
  - Files that may not add up are asked about in the viewer, the terminal and MCP, and the answer is used in the same job.
  - The model is checked before a job starts. A failed model step costs its own text, not the job.
  - Resume, delete and ask in the viewer. One owner per job across processes.
  - Mistyped options and paths get an error that says what to do.
- **Security.**
  - Small files that froze the server for seconds to minutes are read quickly: huge merged ranges, blank rows, very long cells, mixed number styles.
  - Only the server's own page may start, resume or delete jobs, and no other page may frame the viewer.
  - The release workflow uses actions pinned by commit.
- **Whose letter it is.** An email that does not name a customer is never given as the reason for that customer's change.
- **AI cost.** The free models we recommend run in small-model mode by themselves, also from the page: a report takes minutes, not half an hour. Without a document to read, the AI is no longer asked for reasons it could not find: about 96% fewer input tokens on twelve monthly files. Its text that nothing checks is not shown.
- **Speed.** Batched inserts, parallel independent reads and shared queries: a 100,000-row file takes a fraction of the time it did.

## v0.1.0 (2026-11-12)

The first release: files in, a verified and cited report out.

- **Ingest and profile.**
  - Spreadsheets as real tables: region detection, merged headers, totals, several tables per sheet.
  - CSV; PDF, DOCX, EML, MD and TXT sections; an optional Docling path for hard PDFs.
  - Profiling with data-quality findings (unit errors, ambiguous dates, duplicates, gaps) and entity matching.
- **Metric layer.** Definitions drafted (by a model or by deterministic fallbacks), validated by code, shown in plain words, confirmed or kept as flagged assumptions. Each compiles to parameterized SQL.
- **Analysis.**
  - Ten insight templates with noise bands and materiality.
  - Contribution, price–volume–mix, and rate vs mix with a Simpson guard.
  - Impact ranges computed in code.
  - Ranking with one slot per metric family.
- **Documents lane.** BM25 + vector search in DuckDB, reciprocal-rank fusion, an optional reranker, and quarantined extraction with exact quotes.
- **Web lane** (opt-in). A self-hosted SearXNG, sanitized queries, connect-time SSRF blocking, and external benchmarks that are labelled and can never replace your numbers.
- **Agent.** EXPLAIN with fixed tools and causal grades, DECIDE with scenarios, follow-up questions answered with verified claims, and small-model mode.
- **Verifier.** V1–V8. Facts are recomputed and headline metrics re-derived, so a mismatch fails the job. Citations are checked, with a judge model. Causal wording is policed. Recommendations must be grounded.
- **Security.**
  - Injection screening (EN/RU/UZ, look-alike letters, hidden text) and a quarantine; a 23-fixture injection suite in CI.
  - No free code execution.
  - A DNS-rebinding guard and bearer auth on the API.
- **Doors.**
  - CLI: `analyze`, `ask`, `explain`, `serve`, `mcp`, `jobs`, `eval`, `doctor`.
  - HTTP API with SSE and OpenAPI.
  - MCP over stdio and HTTP.
  - Telegram bot (long polling).
  - Vite viewer.
- **Report.** Self-contained `report.html` with clickable citations, cited evidence excerpts and a fact panel for every number.
- **Evals.**
  - 30 generated businesses with planted events, distractors and quality issues, scored honestly; one-command runs.
  - Smoke results for three free Groq models.
  - The v0.1 bars are not all met yet: see evals/RESULTS.md.
- **Models.** Ollama and OpenAI-compatible free endpoints, with rate-limit waits, per-request timeouts and retries of the endpoint's own JSON validation.
