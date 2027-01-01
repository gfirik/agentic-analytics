// A model's reading of unnamed columns (docs/specs/semantics.md §2.6), checked by code before it counts for anything:
// quantity and price only when their product is the amount on nearly every row. What is kept stays a proposal.
import type { Workspace } from "@agentic-analytics/store";
import { halfMinorUnit, identityHolds } from "./detect.ts";
import type { SemanticsSummary } from "./report.ts";
import { type RevisableTable, type RoleEdit, reviseSemantics } from "./revise.ts";
import { lineIdentity } from "./roles.sql.ts";

/** The semantics with the suggestions that hold; the ones given when none does. */
export async function applySuggestions(
  ws: Workspace,
  tables: readonly RevisableTable[],
  current: SemanticsSummary,
  suggested: readonly RoleEdit[],
): Promise<SemanticsSummary> {
  const kept: RoleEdit[] = [];
  for (const table of tables) {
    const mine = suggested.filter((e) => e.table === table.table_id);
    const roles = current.roles.find((r) => r.table_id === table.table_id)?.columns ?? [];
    const column = (role: string) => mine.find((e) => e.role === role)?.column ?? roles.find((c) => c.role === role)?.column;
    const [q, p, a] = [column("quantity"), column("unit_price"), column("amount")];
    let fits = false;
    if (q && p && a) {
      const n = await ws.one<{ matched: number | bigint; total: number | bigint }>(
        lineIdentity(table.name, q, p, a, halfMinorUnit(undefined)),
      );
      fits = identityHolds(Number(n?.matched ?? 0), Number(n?.total ?? 0));
    }
    kept.push(...mine.filter((e) => fits || (e.role !== "quantity" && e.role !== "unit_price")));
  }
  return kept.length ? (await reviseSemantics(ws, tables, current, kept, undefined, "model")).semantics : current;
}
