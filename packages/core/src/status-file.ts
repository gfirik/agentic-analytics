// A job's on-disk status, `<dir>/status.json`, and what a listing shows beside it. Pure file access: who may write
// and who is told about a change is the job manager's business.
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fillPlaceholders } from "@agentic-analytics/report";
import type { Report, Stage } from "@agentic-analytics/schema";

export type JobState = "queued" | "running" | "awaiting_confirmation" | "done" | "failed";

/** What a listing adds: the uploaded file names, and the report's headline once there is one. */
export interface ListFields {
  readonly files?: string[];
  readonly headline?: string;
}

export interface JobStatus extends ListFields {
  readonly job_id: string;
  readonly status: JobState;
  readonly stage?: Stage;
  /** Share of the pipeline's stages finished (0–100); a stage's own progress is in the events. */
  readonly progress: number;
  /** The job runs without a model (JobOptions.numbersOnly): its report takes no questions. */
  readonly numbers_only?: boolean;
  readonly created_at: string;
  readonly updated_at: string;
  /** Milliseconds per completed stage, by stage name. */
  readonly timings: Record<string, number>;
  readonly error?: { readonly code: string; readonly message: string; readonly stage?: Stage };
}

/** The status alone: the list fields are kept in the file for listings, not part of a job's status. */
export function withoutListFields({ files: _files, headline: _headline, ...status }: JobStatus): JobStatus {
  return status;
}

/** The status as stored (list fields included); undefined when the job has none. */
export function readStatus(dir: string, id: string): JobStatus | undefined {
  const path = join(dir, "status.json");
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as JobStatus;
  } catch (err) {
    // A status file cut short by a crash (before writes were atomic) or edited by hand: the job shows as failed with
    // the reason, so the listing still works and the job can be resumed or deleted.
    const at = statSync(path).mtime.toISOString();
    const why = err instanceof Error ? err.message : String(err);
    return {
      job_id: id,
      status: "failed",
      progress: 0,
      created_at: at,
      updated_at: at,
      timings: {},
      error: { code: "UNREADABLE_STATUS", message: `status.json can't be read (${why}); resume or delete the job` },
    };
  }
}

/** Merges `patch` into the stored status, stamped `at`, and returns the new one. */
export function writeStatus(dir: string, id: string, patch: Partial<JobStatus>, at: string): JobStatus {
  const path = join(dir, "status.json");
  const next = {
    job_id: id,
    status: "queued",
    progress: 0,
    created_at: at,
    timings: {},
    ...readStatus(dir, id),
    ...patch,
    updated_at: at,
  } as { -readonly [K in keyof JobStatus]: JobStatus[K] };
  if (patch.status && patch.status !== "failed") delete next.error;
  // A job that runs again has no finished report to show yet.
  if (patch.status && patch.status !== "done") {
    delete next.files;
    delete next.headline;
  }
  // Write a sibling and rename it over the old file (atomic on POSIX and NTFS): a crash mid-write leaves the old
  // status, never a truncated one.
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
    renameSync(tmp, path);
  } catch (err) {
    // A write cut short (a full disk) leaves no stray temp file beside the status.
    rmSync(tmp, { force: true });
    throw err;
  }
  return next;
}

/**
 * What a listing shows of a job. `stored` is its status: what a finished job wrote there is used as is, and only the
 * rest is read from the job's folder (the whole report, for a job finished before the headline was kept).
 * Anything unreadable is left out: one damaged job must not break the list.
 */
export function about(dir: string, stored: ListFields = {}): ListFields {
  const out: { -readonly [K in keyof ListFields]: ListFields[K] } = {};
  try {
    out.files = stored.files ?? readdirSync(join(dir, "input")).sort();
    out.headline = stored.headline ?? reportHeadline(dir);
  } catch {
    // No input folder, or no report yet.
  }
  return out;
}

function reportHeadline(dir: string): string {
  const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8")) as Report;
  return fillPlaceholders(report.summary.headline, report.facts);
}
