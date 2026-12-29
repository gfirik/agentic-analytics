// `aa ask`, `aa explain` and `aa jobs`: follow-ups on finished jobs through the job manager (interfaces §2).
// Numbers are printed from the report's facts, never recomputed.
import type { JobManager } from "@agentic-analytics/core";
import { formatFact } from "@agentic-analytics/report";

export async function askCommand(manager: JobManager, id: string, question: string, print: (l: string) => void): Promise<number> {
  const a = await manager.ask(id, question);
  if (!a.claims.length) print(a.notCovered ?? "The report does not answer this question.");
  for (const [i, c] of a.claims.entries()) {
    print(`• ${a.texts[i]}`);
    const sources = [...new Set(c.citations.map((x) => x.source_id))];
    if (sources.length) print(`  sources: ${sources.join(", ")}`);
  }
  if (a.dropped.length) print(`(${a.dropped.length} statement(s) failed verification and were left out)`);
  return 0;
}

export async function explainCommand(manager: JobManager, id: string, factId: string, print: (l: string) => void): Promise<number> {
  const x = await manager.explain(id, factId);
  print(`${x.fact.id} = ${formatFact(x.fact)}   (${x.fact.label})`);
  if (x.definition) print(`definition: ${x.definition.text}`);
  if (x.fact.computation.kind === "sql") {
    print("sql:");
    for (const l of (x.fact.computation.sql ?? "").split("\n")) print(`  ${l}`);
    print(`params: ${JSON.stringify(x.fact.computation.params ?? {})}`);
  } else {
    print(`function: ${x.fact.computation.fn}`);
    for (const i of x.inputs) print(`  ${i.id} = ${formatFact(i)}   (${i.label})`);
  }
  for (const t of x.rows) {
    print(`input rows from ${t.source_id} (${t.rows.length} shown):`);
    for (const r of t.rows.slice(0, 10)) print(`  ${JSON.stringify(r)}`);
  }
  return 0;
}

const age = (at: string, now: number): string => {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / (24 * 60))} days ago`;
};

/** One line per job, newest first: its id, where it stands, its age, its files and the report's headline. */
export async function jobsList(manager: JobManager, print: (l: string) => void, now = Date.now()): Promise<number> {
  const jobs = await manager.list();
  if (!jobs.length) print("no jobs");
  for (const j of jobs) {
    const status = j.status === "awaiting_confirmation" ? "waiting for review" : j.status;
    const [first, ...more] = j.files ?? [];
    const files = first ? `${first}${more.length ? ` +${more.length}` : ""}` : "";
    print(`${j.job_id}  ${status.padEnd(18)}  ${age(j.created_at, now).padEnd(11)}  ${files}${j.headline ? `  ${j.headline}` : ""}`);
  }
  return 0;
}
