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

/**
 * A job's status in plain words, as the CLI and the viewer list it. "stopped", not "failed": the status also covers a
 * job interrupted by a restart, which only needs resuming.
 */
export const STATUS_WORDS = {
  queued: "waiting its turn",
  running: "running",
  awaiting_confirmation: STAGE_NAMES.AWAIT_CONFIRM.toLowerCase(),
  done: "done",
  failed: "stopped",
} as const;

/** How long before `now` (milliseconds since the epoch) the ISO time `at` was. */
export function ago(at: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / (24 * 60))} days ago`;
}
