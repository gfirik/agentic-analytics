// `aa run <paths…>`: one full job (ingest → … → verify → render) in a job folder, with the configured models.
// `aa run --resume <folder>` continues a job that was interrupted. Prints each stage as it starts and ends, then a
// short summary with the paths of the verified report.json and report.html.

import { type JobDeps, type JobOptions, PipelineError, runJob } from "@agentic-analytics/core";
import type { InputFile } from "@agentic-analytics/ingest";
import { recommendationsNote } from "@agentic-analytics/report";
import { type JobEvent, STAGE_NAMES } from "@agentic-analytics/schema";
import { shownLines } from "./ending.ts";

/** Exit code of a job that finished but read no numbers (1 means failure). */
export const NO_NUMBERS_EXIT = 2;

export interface RunCommandInput {
  readonly dir: string;
  /** Files for a new job; empty when resuming. */
  readonly files: readonly InputFile[];
  readonly options?: JobOptions;
}

export function formatEvent(e: JobEvent): string | undefined {
  switch (e.type) {
    case "stage_started":
      return `▸ ${STAGE_NAMES[e.stage]}`;
    case "stage_completed":
      return `✓ ${STAGE_NAMES[e.stage]} (${Math.round(e.duration_ms)} ms)`;
    case "failed":
      return `✗ ${e.stage ? STAGE_NAMES[e.stage] : "job"} failed: ${e.error.code}: ${e.error.message}`;
    case "warning":
      return `! ${e.message}`;
    default:
      return undefined;
  }
}

export async function runCommand(
  input: RunCommandInput,
  deps: JobDeps & { out: (line: string) => void; resumeFlags?: readonly string[] },
): Promise<number> {
  let out: Awaited<ReturnType<typeof runJob>>;
  try {
    out = await runJob(
      { dir: input.dir, ...(input.files.length ? { files: input.files } : {}), ...(input.options ? { options: input.options } : {}) },
      {
        ...deps,
        onEvent: (e) => {
          const line = formatEvent(e);
          if (line) deps.out(line);
        },
      },
    );
  } catch (err) {
    if (!(err instanceof PipelineError)) throw err;
    // The stage line (✗ …) is already printed; say how to continue rather than dumping a stack.
    deps.out("");
    deps.out(
      `The job stopped at ${err.stage ? STAGE_NAMES[err.stage] : "?"}. Completed stages are saved; fix the cause, then continue with:`,
    );
    deps.out(`  aa run --resume ${[input.dir, ...(deps.resumeFlags ?? [])].join(" ")}`);
    return 1;
  }
  const r = out.report;
  deps.out("");
  deps.out(`job ${out.jobId} · ${r.findings.length} finding(s) · ${r.recommendations.length} recommendation(s) · ${r.facts.length} facts`);
  for (const f of r.findings) deps.out(`  ${f.id} ${f.title}`);
  for (const l of shownLines(r, r.findings.length)) deps.out(l);
  const note = recommendationsNote(r);
  if (note) deps.out(note);
  deps.out(`report (verified): ${out.reportPath}`);
  deps.out(`html: ${out.htmlPath}`);
  if (out.run.skipped.length) deps.out(`skipped: ${out.run.skipped.map((s) => STAGE_NAMES[s]).join(", ")}`);
  if (r.summary.no_numbers) {
    deps.out(r.summary.headline);
    return NO_NUMBERS_EXIT;
  }
  return 0;
}
