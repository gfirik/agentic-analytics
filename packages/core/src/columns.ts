// Where the AI may help to read a file (semantics §2.6): after every label and cell is screened, before metrics are drafted.
import { MAX_ASKED_TABLES, suggestColumns, unread } from "@agentic-analytics/agent";
import { heldBack } from "@agentic-analytics/metrics";
import type { ModelClient } from "@agentic-analytics/models";
import { applySuggestions, type ProfileSummary, type RoleEdit } from "@agentic-analytics/profile";
import type { Workspace } from "@agentic-analytics/store";
import type { Logger } from "./log.ts";

/** The roles with a model's reading of the columns the code could not name (semantics §2.6); without an answer, as they were. */
export async function namedByModel(
  ws: Workspace,
  model: ModelClient,
  summary: ProfileSummary,
  quarantined: ReadonlySet<string>,
  log: Logger,
): Promise<ProfileSummary["semantics"]> {
  const { semantics } = summary;
  if (!semantics || heldBack(summary)) return semantics;
  const edits: RoleEdit[] = [];
  let asked = 0;
  for (const table of summary.tables) {
    const roles = semantics.roles.find((r) => r.table_id === table.table_id);
    if (!roles || quarantined.has(table.table_id) || !unread(table, roles)) continue;
    if (asked++ >= MAX_ASKED_TABLES) break;
    try {
      edits.push(...(await suggestColumns(model, table, roles)));
    } catch (err) {
      // The person can still pick the columns: a model that does not answer never stops the job here.
      log.warn("columns not suggested", { table: table.table_id, error: err instanceof Error ? err.message : String(err) });
      break;
    }
  }
  return edits.length ? applySuggestions(ws, summary.tables, semantics, edits) : semantics;
}
