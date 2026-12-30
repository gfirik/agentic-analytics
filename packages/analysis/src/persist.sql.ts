// Writes an analysis to the job workspace: its facts, insights and decompositions (store migrations), and later the facts
// the agent's tools add.
import type { Fact } from "@agentic-analytics/schema";
import { sql, type Workspace } from "@agentic-analytics/store";
import type { AnalysisResult } from "./runner.ts";

export async function persist(ws: Workspace, r: AnalysisResult): Promise<void> {
  await persistFacts(ws, r.facts);
  await ws.insert(
    sql`INSERT INTO insights VALUES`,
    r.insights.map(
      (i) =>
        sql`(${i.id}, ${i.template}, ${i.metric}, ${i.period}, ${JSON.stringify(i)}::JSON, ${JSON.stringify(Object.values(i.facts))}::VARCHAR[])`,
    ),
  );
  await ws.insert(
    sql`INSERT INTO decompositions VALUES`,
    r.decompositions.map(
      (d) => sql`(${d.id}, ${d.method}, ${d.insight}, ${JSON.stringify(d)}::JSON, ${JSON.stringify(Object.values(d.facts))}::VARCHAR[])`,
    ),
  );
}

/** Appends facts to the workspace `facts` table (the analysis, then any facts the agent's tools add). */
export async function persistFacts(ws: Workspace, facts: readonly Fact[]): Promise<void> {
  await ws.insert(
    sql`INSERT INTO facts (id, label, value, unit, currency, scale, metric_id, kind, sql, params, fn, inputs, input_rows, definition_id) VALUES`,
    facts.map((f) => {
      const c = f.computation;
      return sql`(${f.id}, ${f.label}, ${f.value}, ${f.unit}, ${f.currency ?? null}, ${f.scale ?? null}, ${f.metric_id ?? null}, ${c.kind}, ${c.sql ?? null},
        ${c.params ? JSON.stringify(c.params) : null}::JSON, ${c.fn ?? null}, ${JSON.stringify(c.inputs ?? [])}::VARCHAR[], ${JSON.stringify(f.citations)}::JSON, ${f.metric_id ?? null})`;
    }),
  );
}
