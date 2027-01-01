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
  PROFILE: "Checking your columns",
  METRICS_DRAFT: "Preparing the calculations",
  AWAIT_CONFIRM: "Waiting for your answers",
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

/** Why files with the same columns may not be one table (ingestion spec §7a), to follow “they look alike, but”. */
export const WHY_NOT_ADDED = {
  versions: "the same days are in several of them with some sales that differ, as if a file had been corrected",
  same_period: "the same month is in several of them, and adding them could count the same sales again",
  different_columns: "some of them have a column the others do not",
  different_types: "a column holds numbers in some of them and words or dates in others",
  different_kind: "they do not look like the same kind of table",
  currency: "they are not all in the same currency",
  scale: "the amounts in some are of another size, as if they were in another unit",
  date_order: "their dates are written in different orders",
  running_totals: "the amounts grow from file to file like running totals, and adding those would count sales many times",
} as const;
export type NotAddedReason = keyof typeof WHY_NOT_ADDED;
/** Every reason, to follow the same words: a person who answers has to have seen all of them. */
export const whyNotAdded = (reasons: readonly NotAddedReason[]): string => reasons.map((r) => WHY_NOT_ADDED[r]).join("; also, ");
export const NOT_ADDED_REASONS = Object.keys(WHY_NOT_ADDED) as [NotAddedReason, ...NotAddedReason[]];

/** A person's answer about such files: one table, or only one of them. */
export const SAME_COLUMNS = ["add", "separate"] as const;
export type SameColumnsChoice = (typeof SAME_COLUMNS)[number];

/** What to say when a question got no sentence: an answer our checks refused is not the same as a report without one. */
export function noAnswer(a: { readonly notCovered?: string | undefined; readonly dropped: readonly unknown[] }): string {
  if (a.notCovered) return a.notCovered;
  return a.dropped.length
    ? "The AI's answer did not pass our checks, so it is not shown. Try asking in other words, for example by how much."
    : "The report does not answer this question.";
}
