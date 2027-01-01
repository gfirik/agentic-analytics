// Is a document about the customer, product or shop a finding names? (agent-and-verifier §3)
import { entityKind, normalizeEntity } from "@agentic-analytics/profile";
import { sql, type Workspace } from "@agentic-analytics/store";
import type { Extract } from "./extractor.ts";

/** Two words of a name are enough to know it again ("Green Leaf" for "Green Leaf Bakery"); a one-word name needs its word. */
export function namesMember(text: string, member: string): boolean {
  const words = [...new Set(normalizeEntity(member).split(" "))].filter(Boolean);
  const said = new Set(normalizeEntity(text).split(" "));
  return words.length > 0 && words.filter((w) => said.has(w)).length >= Math.min(2, words.length);
}

/**
 * The extracts a finding about one member may cite, and the ids of those whose document names that member. An email speaks for whoever
 * wrote it: one that does not name the customer is another company's letter and is left out, so its pause is never told as this
 * customer's. Any other document (a price list, notes) stays, but only as something that happened at the same time.
 */
export async function aboutMember(
  ws: Workspace,
  member: { readonly dimension: string; readonly value: string | null } | undefined,
  evidence: readonly Extract[],
): Promise<{ readonly evidence: Extract[]; readonly unnamed: ReadonlySet<string> }> {
  const name = member?.value;
  if (!member || !name || !evidence.length) return { evidence: [...evidence], unnamed: new Set() };
  const sources = new Map(
    (await ws.all<{ id: string; kind: string; text: string | null }>(sql`SELECT id, kind, text FROM sources WHERE kind <> 'table'`)).map(
      (s) => [s.id, s],
    ),
  );
  const unnamed = new Set(
    evidence.filter((e) => !namesMember(`${e.file} ${sources.get(e.citation.source_id)?.text ?? ""}`, name)).map((e) => e.id),
  );
  const letter = (e: Extract) => sources.get(e.citation.source_id)?.kind === "email";
  return { evidence: evidence.filter((e) => !(unnamed.has(e.id) && letter(e) && entityKind(member.dimension) === "customer")), unnamed };
}
