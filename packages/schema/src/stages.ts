// The pipeline stages in run order (ARCHITECTURE §2). A plain array with no zod, so the browser viewer can import it
// (`@agentic-analytics/schema/stages`) without bundling the schema library. The `Stage` enum is built from it.
export const STAGES = [
  "INGEST",
  "PROFILE",
  "METRICS_DRAFT",
  "AWAIT_CONFIRM",
  "MEASURE",
  "DETECT",
  "DECOMPOSE",
  "INDEX_DOCS",
  "WEB_CONTEXT",
  "EXPLAIN",
  "DECIDE",
  "VERIFY",
  "RENDER",
] as const;

/** What each stage is doing, in plain words: the one set of names the CLI, the viewer and the Telegram bot show. */
export const STAGE_NAMES: Readonly<Record<(typeof STAGES)[number], string>> = {
  INGEST: "Reading files",
  PROFILE: "Profiling tables",
  METRICS_DRAFT: "Drafting metrics",
  AWAIT_CONFIRM: "Waiting for your review",
  MEASURE: "Measuring",
  DETECT: "Finding changes",
  DECOMPOSE: "Breaking changes down",
  INDEX_DOCS: "Reading documents",
  WEB_CONTEXT: "Preparing web search",
  EXPLAIN: "Explaining the changes",
  DECIDE: "Choosing actions",
  VERIFY: "Verifying every number",
  RENDER: "Writing the report",
};
