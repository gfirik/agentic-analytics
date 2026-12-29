// The in-process job runner every door uses (ARCHITECTURE §1, §6): jobs live in `<root>/<jobId>/`, run one at a
// time (concurrency 1 by default on CPU-only hosts), and stream their events to subscribers. The API, MCP server,
// CLI and Telegram bot are thin adapters over this class, so the same files give the same report through any door.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InputFile } from "@agentic-analytics/ingest";
import type { ModelClient } from "@agentic-analytics/models";
import type { RoleErrorCode } from "@agentic-analytics/profile";
import { fillPlaceholders } from "@agentic-analytics/report";

const ROLE_ERROR_CODES: readonly string[] = ["UNKNOWN_ROLE", "UNKNOWN_COLUMN", "UNKNOWN_BUSINESS_MODEL"] satisfies RoleErrorCode[];
const isRoleErrorCode = (code: string): code is RoleErrorCode => ROLE_ERROR_CODES.includes(code);

import { type ConfirmView, type JobEvent, type Report, STAGES, type Stage } from "@agentic-analytics/schema";
import { sql, Workspace } from "@agentic-analytics/store";
import { buildConfirmView, confirmJob } from "./confirm.ts";
import { cleanFileName } from "./file-name.ts";
import { type Answer, askJob, explainFact, type FactExplanation } from "./followup.ts";
import { type JobDeps, JobError, type JobOptions, runJob } from "./job.ts";
import { acquireLock, type LockOwner, lockOwner } from "./lock.ts";

export class ManagerError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "BUSY" | "NOT_READY" | "BAD_REQUEST" | "FINISHED" | "NO_MODEL" | RoleErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ManagerError";
  }
}

export type JobState = "queued" | "running" | "awaiting_confirmation" | "done" | "failed";

export interface JobStatus {
  readonly job_id: string;
  readonly status: JobState;
  readonly stage?: Stage;
  /** Share of the pipeline's stages finished (0–100); a stage's own progress is in the events. */
  readonly progress: number;
  readonly created_at: string;
  readonly updated_at: string;
  /** Milliseconds per completed stage, by stage name. */
  readonly timings: Record<string, number>;
  readonly error?: { readonly code: string; readonly message: string; readonly stage?: Stage };
  /** In listings only: the uploaded file names, and the report's headline once there is one. */
  readonly files?: string[];
  readonly headline?: string;
}

/** A job's options as `options.json` keeps them: the run's own, plus what a resume must repeat. */
export type StoredOptions = JobOptions & {
  /** The embedder the job's documents are indexed with ("hash" or a model name): a resume must use the same one. */
  readonly embedder?: string;
};

export interface ManagerOptions {
  /** Folder that holds one folder per job (default `data/jobs`). */
  readonly root: string;
  /** Models, embedder and web lane for a job (called when the job starts or resumes). */
  readonly deps: (options: StoredOptions) => JobDeps;
  /** The model for follow-up questions (the planner and judge roles). */
  readonly model: ModelClient;
  /** Option defaults for every new job, whichever door creates it (e.g. small-model mode from the model profile). */
  readonly defaults?: Partial<StoredOptions>;
  readonly now?: () => Date;
  /**
   * Checked before a job is created or resumed, so a missing model fails in seconds with the fix, not after the
   * analysis. Throws with the message the person sees.
   */
  readonly preflight?: (options: StoredOptions) => Promise<void>;
  /** How often `wait` looks at a job another process is running (default 500 ms). */
  readonly pollMs?: number;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;
const TERMINAL: readonly JobState[] = ["done", "failed", "awaiting_confirmation"];

export class JobManager {
  private readonly listeners = new Map<string, Set<(e: JobEvent) => void>>();
  private readonly waiters = new Map<string, Set<(s: JobStatus) => void>>();
  /** Events of jobs run by this process, kept so a late subscriber gets the history while the job holds its file. */
  private readonly live = new Map<string, JobEvent[]>();
  private readonly active = new Set<string>();
  /**
   * Jobs a confirm or resume holds between its BUSY check and enqueue: the call awaits the job's DuckDB file in
   * between, and a second call (or a read of that file) passing the check in that gap would run the job twice.
   */
  private readonly claimed = new Set<string>();
  /** Reads of a job's DuckDB file in progress (metrics, events, ask, explain), by job: a confirm or resume waits for none. */
  private readonly readers = new Map<string, number>();
  /** The cross-process locks this manager holds, counted: a queued job, a confirm and a read may overlap. */
  private readonly locks = new Map<string, { release: () => void; n: number }>();
  private queue: Promise<void> = Promise.resolve();
  private readonly now: () => Date;

  /** The folder holding one folder per job. */
  get root(): string {
    return this.opts.root;
  }

  constructor(private readonly opts: ManagerOptions) {
    this.now = opts.now ?? (() => new Date());
    mkdirSync(opts.root, { recursive: true });
  }

  private dir(id: string): string {
    if (!ID.test(id)) throw new ManagerError("NOT_FOUND", `no job ${id}`);
    const d = join(this.opts.root, id);
    if (!existsSync(d)) throw new ManagerError("NOT_FOUND", `no job ${id}`);
    return d;
  }

  /** Takes (or shares) the job's lock; BUSY when another process has it. */
  private hold(id: string): () => void {
    let lock = this.locks.get(id);
    if (!lock) {
      const release = acquireLock(this.dir(id));
      if (!release) throw this.busy(id, lockOwner(join(this.opts.root, id)));
      lock = { release, n: 0 };
      this.locks.set(id, lock);
    }
    lock.n++;
    return () => {
      if (--lock.n) return;
      this.locks.delete(id);
      lock.release();
    };
  }

  private busy(id: string, owner?: LockOwner): ManagerError {
    const who = owner?.pid ? ` in another process (process ${owner.pid} on ${owner.host}); wait for it, or stop it` : "";
    return new ManagerError("BUSY", `job ${id} is running${who}`);
  }

  private async check(options: StoredOptions): Promise<void> {
    try {
      await this.opts.preflight?.(options);
    } catch (err) {
      throw new ManagerError("NO_MODEL", err instanceof Error ? err.message : String(err));
    }
  }

  private settle(id: string, s: JobStatus): void {
    for (const w of this.waiters.get(id) ?? []) w(s);
  }

  private write(id: string, patch: Partial<JobStatus>): JobStatus {
    const path = join(this.opts.root, id, "status.json");
    const prev = this.readStatus(id);
    const at = this.now().toISOString();
    const next = {
      job_id: id,
      status: "queued",
      progress: 0,
      created_at: at,
      timings: {},
      ...prev,
      ...patch,
      updated_at: at,
    } as JobStatus;
    if (patch.status && patch.status !== "failed") delete (next as { error?: unknown }).error;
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
    if (TERMINAL.includes(next.status)) this.settle(id, next);
    return next;
  }

  /** Starts a new job; it runs when the queue reaches it. */
  async create(files: readonly InputFile[], options: JobOptions, jobId?: string): Promise<JobStatus> {
    if (!files.length) throw new ManagerError("BAD_REQUEST", "a job needs at least one file");
    const stored: StoredOptions = { ...this.opts.defaults, ...options };
    await this.check(stored);
    const stamp = this.now()
      .toISOString()
      .replace(/[-:.TZ]/g, "")
      .slice(0, 14);
    const id = jobId ?? `job-${stamp}-${crypto.randomUUID().slice(0, 6)}`;
    if (!ID.test(id)) throw new ManagerError("BAD_REQUEST", `invalid job id ${id}`);
    const dir = join(this.opts.root, id);
    if (existsSync(dir)) throw new ManagerError("BAD_REQUEST", `job ${id} exists`);
    mkdirSync(join(dir, "input"), { recursive: true });
    let s: JobStatus;
    let release: (() => void) | undefined;
    try {
      // Held before the status exists, so no other process ever sees this job without an owner.
      release = this.hold(id);
      const used = new Set<string>();
      for (const [i, f] of files.entries()) {
        // File names come from uploads: a clean base name (file-name.ts), and never overwrite another file.
        let name = cleanFileName(f.name, `file-${i + 1}`);
        for (let n = 2; used.has(name.toLowerCase()); n++) name = cleanFileName(f.name, `file-${i + 1}`, ` (${n})`);
        used.add(name.toLowerCase());
        writeFileSync(join(dir, "input", name), f.bytes);
      }
      writeFileSync(join(dir, "options.json"), `${JSON.stringify(stored, null, 2)}\n`);
      s = this.write(id, { status: "queued" });
    } catch (err) {
      // A folder with no status.json is never listed and never cleaned up: take it away, then report the error.
      release?.();
      rmSync(dir, { recursive: true, force: true });
      throw err;
    }
    this.enqueue(id);
    release();
    return s;
  }

  /** `history`: events the job already has (a resumed job), so a late subscriber still sees its earlier stages. */
  private enqueue(id: string, history: JobEvent[] = []): void {
    const release = this.hold(id);
    this.active.add(id);
    this.live.set(id, this.live.get(id) ?? history);
    // execute never rejects, so one broken job can't stall the queue.
    this.queue = this.queue.then(() => this.execute(id)).finally(release);
  }

  private async execute(id: string): Promise<void> {
    const dir = join(this.opts.root, id);
    const timings: Record<string, number> = {};
    try {
      const options = JSON.parse(readFileSync(join(dir, "options.json"), "utf8")) as StoredOptions;
      Object.assign(timings, this.readStatus(id)?.timings ?? {});
      this.write(id, { status: "running" });
      const deps = this.opts.deps(options);
      await runJob(
        { dir, jobId: id, options },
        {
          ...deps,
          onEvent: (e) => {
            deps.onEvent?.(e);
            this.live.get(id)?.push(e);
            if (e.type === "stage_started") this.write(id, { stage: e.stage });
            if (e.type === "stage_completed") {
              timings[e.stage] = e.duration_ms;
              this.write(id, { stage: e.stage, timings, progress: Math.round(((STAGES.indexOf(e.stage) + 1) / STAGES.length) * 100) });
            }
            for (const l of this.listeners.get(id) ?? []) l(e);
          },
        },
      );
      this.write(id, { status: "done", progress: 100, timings });
    } catch (err) {
      if (err instanceof JobError && err.code === "AWAITING_CONFIRMATION")
        this.write(id, { status: "awaiting_confirmation", stage: "AWAIT_CONFIRM" });
      else {
        // A stage failure carries the stage's own error as its cause (e.g. PROVIDER when no model answers).
        const cause = err instanceof Error && err.cause instanceof Error ? err.cause : undefined;
        const codeOf = (e: unknown) => (e instanceof Error && "code" in e && typeof e.code === "string" ? e.code : undefined);
        const code = codeOf(cause) ?? codeOf(err) ?? "FAILED";
        const stage = err instanceof Error && "stage" in err ? (err.stage as Stage | undefined) : undefined;
        const message = err instanceof Error ? err.message : String(err);
        try {
          this.write(id, { status: "failed", error: { code, message, ...(stage ? { stage } : {}) } });
        } catch {
          // The job folder is gone (removed by hand mid-run) or can't be written: nothing to record, but whoever
          // waits still hears how it ended.
          const at = this.now().toISOString();
          this.settle(id, {
            job_id: id,
            status: "failed",
            progress: 0,
            created_at: at,
            updated_at: at,
            timings,
            error: { code, message },
          });
        }
      }
    } finally {
      this.active.delete(id);
      // The events are in the job's DuckDB file; keep memory for running jobs only.
      this.live.delete(id);
    }
  }

  private readStatus(id: string): JobStatus | undefined {
    const path = join(this.opts.root, id, "status.json");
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

  async status(id: string): Promise<JobStatus> {
    const dir = this.dir(id);
    let s = this.readStatus(id);
    if (!s) throw new ManagerError("NOT_FOUND", `no job ${id}`);
    const unfinished = (x: JobStatus) => (x.status === "running" || x.status === "queued") && !this.active.has(id);
    const abandoned = () => !this.locks.has(id) && !lockOwner(dir);
    // Read again after finding no owner: a process that just finished writes its status before it lets go.
    if (unfinished(s) && abandoned()) s = this.readStatus(id) ?? s;
    // A job no process is running any more (the server restarted mid-run) is reported as failed: resume it.
    if (unfinished(s) && abandoned())
      return { ...s, status: "failed", error: { code: "INTERRUPTED", message: "the engine stopped while this job ran; resume it" } };
    return s;
  }

  /** Resolves when the job is done, failed or waiting for confirmation. */
  async wait(id: string): Promise<JobStatus> {
    // The waiter is registered before the status is read: a job that ends while the read is pending notifies it,
    // instead of finishing in the gap between the read and the registration and never resolving the wait.
    const set = this.waiters.get(id) ?? new Set();
    this.waiters.set(id, set);
    let once: (x: JobStatus) => void = () => {};
    let poll: ReturnType<typeof setInterval> | undefined;
    // An id with no waiters left leaves the map, so neither finished jobs nor unknown ids accumulate entries.
    const drop = () => {
      clearInterval(poll);
      set.delete(once);
      if (!set.size && this.waiters.get(id) === set) this.waiters.delete(id);
    };
    let fail: (err: unknown) => void = () => {};
    const ended = new Promise<JobStatus>((resolve, reject) => {
      once = (x: JobStatus) => {
        drop();
        resolve(x);
      };
      fail = (err) => {
        drop();
        reject(err);
      };
      set.add(once);
    });
    const s = await this.status(id).catch((err: unknown) => {
      drop();
      throw err;
    });
    if (TERMINAL.includes(s.status)) {
      drop();
      return s;
    }
    // A job another process runs sends us nothing: its status file is the only news (and its lock, if it dies).
    poll = setInterval(() => {
      if (this.active.has(id)) return;
      this.status(id).then((x) => {
        if (TERMINAL.includes(x.status)) once(x);
      }, fail);
    }, this.opts.pollMs ?? 500);
    return ended;
  }

  /** All events so far, then live ones; returns an unsubscribe function. */
  async subscribe(id: string, listener: (e: JobEvent) => void): Promise<() => void> {
    // Listen first and buffer, then replay the history: an event emitted while the history is read is neither lost
    // nor delivered twice (each seq goes out once, in order).
    let replayed = false;
    let last = -1;
    const buffered: JobEvent[] = [];
    const deliver = (e: JobEvent) => {
      if (e.seq <= last) return;
      last = e.seq;
      listener(e);
    };
    const live = (e: JobEvent) => (replayed ? deliver(e) : void buffered.push(e));
    const set = this.listeners.get(id) ?? new Set();
    set.add(live);
    this.listeners.set(id, set);
    try {
      for (const e of await this.events(id)) deliver(e);
      replayed = true;
      for (const e of buffered) deliver(e);
    } catch (err) {
      // A failed history read, or a listener that throws during the replay: no listener is left behind.
      set.delete(live);
      throw err;
    }
    return () => set.delete(live);
  }

  async events(id: string): Promise<JobEvent[]> {
    return this.readEvents(id, (f) => this.withWorkspace(id, f));
  }

  /** `open`: how the job's file is opened (shared by a reader, or as is by the confirm or resume that holds the job). */
  private async readEvents(id: string, open: (f: (ws: Workspace) => Promise<JobEvent[]>) => Promise<JobEvent[]>): Promise<JobEvent[]> {
    const dir = this.dir(id);
    const mem = this.live.get(id);
    if (mem) return [...mem];
    // Another process runs it: its events can't be read until it lets go, even before it has a database.
    if (!this.locks.has(id) && lockOwner(dir)) throw this.busy(id, lockOwner(dir));
    if (!existsSync(join(dir, "job.duckdb"))) return [];
    return open(async (ws) => {
      const rows = await ws.all<{ seq: number; type: string; at: string; payload: string }>(
        sql`SELECT seq, type, strftime(occurred_at, '%Y-%m-%dT%H:%M:%S.%gZ') AS at, payload::VARCHAR AS payload
            FROM events WHERE job_id = ${id} ORDER BY seq`,
      );
      return rows.map((r) => ({ ...(JSON.parse(r.payload) as object), job_id: id, seq: r.seq, at: r.at, type: r.type }) as JobEvent);
    });
  }

  private async withWorkspace<T>(id: string, f: (ws: Workspace) => Promise<T>): Promise<T> {
    return this.shared(id, () => this.openWorkspace(id, f));
  }

  private async openWorkspace<T>(id: string, f: (ws: Workspace) => Promise<T>): Promise<T> {
    const ws = await Workspace.open(join(this.dir(id), "job.duckdb"));
    try {
      return await f(ws);
    } finally {
      ws.close();
    }
  }

  /** Runs a read of the job's file; BUSY while the job runs or a confirm or resume holds it. Reads may overlap. */
  private async shared<T>(id: string, f: () => Promise<T>): Promise<T> {
    this.dir(id);
    if (this.active.has(id) || this.claimed.has(id)) throw this.busy(id);
    const release = this.hold(id);
    this.readers.set(id, (this.readers.get(id) ?? 0) + 1);
    try {
      return await f();
    } finally {
      release();
      const n = (this.readers.get(id) ?? 1) - 1;
      if (n) this.readers.set(id, n);
      else this.readers.delete(id);
    }
  }

  /**
   * Holds the job for a confirm or resume: the check and the claim happen in one synchronous step, so a second call
   * is BUSY. `f` either enqueues the job (which marks it active before the claim is released) or leaves it idle.
   */
  private async exclusive<T>(id: string, f: () => Promise<T>): Promise<T> {
    this.dir(id);
    if (this.active.has(id) || this.claimed.has(id) || this.readers.has(id)) throw this.busy(id);
    const release = this.hold(id);
    this.claimed.add(id);
    try {
      return await f();
    } finally {
      release();
      this.claimed.delete(id);
    }
  }

  /** The confirm screen: the drafted (or confirmed) metrics, the column roles, table kinds and business model (semantics §5). */
  async metrics(id: string): Promise<ConfirmView> {
    return this.withWorkspace(id, async (ws) => {
      try {
        return await buildConfirmView(ws);
      } catch (err) {
        if (err instanceof JobError) throw new ManagerError("NOT_READY", err.message);
        throw err;
      }
    });
  }

  /**
   * Confirms or revises the metrics and roles of a job waiting at AWAIT_CONFIRM. With metrics it resumes the job; with
   * roles only it re-drafts the code's metrics and the job keeps waiting (the returned status says which).
   */
  async confirm(id: string, yaml: string): Promise<JobStatus> {
    return this.exclusive(id, async () => {
      let outcome: Awaited<ReturnType<typeof confirmJob>>;
      try {
        outcome = await confirmJob(this.dir(id), yaml);
      } catch (err) {
        // Only a refused request maps to a client error: a bad metrics file, or a role, column or business model the
        // job doesn't have. Any other JobError is the job's own failure and goes up unchanged.
        if (err instanceof JobError && err.code === "BAD_METRICS") throw new ManagerError("BAD_REQUEST", err.message);
        if (err instanceof JobError && isRoleErrorCode(err.code)) throw new ManagerError(err.code, err.message);
        throw err;
      }
      if (!outcome.resume) return this.status(id);
      return this.requeue(id);
    });
  }

  /** Continues a failed or interrupted job from its last completed stage. */
  async resume(id: string): Promise<JobStatus> {
    return this.exclusive(id, async () => {
      if (this.readStatus(id)?.status === "done") throw new ManagerError("FINISHED", `job ${id} is already finished; nothing to resume`);
      let options: StoredOptions = { today: "" };
      try {
        options = JSON.parse(readFileSync(join(this.dir(id), "options.json"), "utf8")) as StoredOptions;
      } catch {
        // The run itself reports unreadable options.
      }
      await this.check(options);
      return this.requeue(id);
    });
  }

  /** Queues a held job again with its history (called inside `exclusive`). */
  private async requeue(id: string): Promise<JobStatus> {
    const history = await this.readEvents(id, (f) => this.openWorkspace(id, f));
    const s = this.write(id, { status: "queued" });
    this.enqueue(id, history);
    return s;
  }

  async report(id: string): Promise<Report> {
    const path = join(this.dir(id), "report.json");
    if (!existsSync(path)) throw new ManagerError("NOT_READY", `job ${id} has no report yet`);
    return JSON.parse(readFileSync(path, "utf8")) as Report;
  }

  async reportHtml(id: string): Promise<string> {
    const path = join(this.dir(id), "report.html");
    if (!existsSync(path)) throw new ManagerError("NOT_READY", `job ${id} has no report yet`);
    return readFileSync(path, "utf8");
  }

  /** `texts`: each claim with its numbers filled in, for doors that only print. */
  async ask(id: string, question: string): Promise<Answer & { readonly texts: string[] }> {
    return this.shared(id, async () => {
      const dir = this.dir(id);
      if (!existsSync(join(dir, "report.json"))) throw new ManagerError("NOT_READY", `job ${id} has no report yet`);
      const a = await askJob(dir, question, this.opts.model);
      return { ...a, texts: a.claims.map((c) => fillPlaceholders(c.text, a.facts)) };
    });
  }

  async explain(id: string, factId: string): Promise<FactExplanation> {
    return this.shared(id, async () => {
      const dir = this.dir(id);
      if (!existsSync(join(dir, "report.json"))) throw new ManagerError("NOT_READY", `job ${id} has no report yet`);
      try {
        return await explainFact(dir, factId);
      } catch (err) {
        if (err instanceof Error && "code" in err && err.code === "UNKNOWN_FACT") throw new ManagerError("NOT_FOUND", err.message);
        throw err;
      }
    });
  }

  async delete(id: string): Promise<void> {
    const dir = this.dir(id);
    // Nor while a confirm, resume or read has the job's file open: removing it under them fails them midway.
    if (this.active.has(id) || this.claimed.has(id) || this.readers.has(id)) throw this.busy(id);
    const release = this.hold(id);
    try {
      rmSync(dir, { recursive: true, force: true });
      this.live.delete(id);
    } finally {
      release();
    }
  }

  /** Newest first, with each job's file names and, once it has a report, its headline. */
  async list(): Promise<JobStatus[]> {
    const ids = readdirSync(this.opts.root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && ID.test(d.name) && existsSync(join(this.opts.root, d.name, "status.json")))
      .map((d) => d.name);
    const jobs = await Promise.all(ids.map(async (id) => ({ ...(await this.status(id)), ...this.about(id) })));
    return jobs.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.job_id.localeCompare(a.job_id));
  }

  /** What a listing adds to the status. Anything unreadable is left out: one damaged job must not break the list. */
  private about(id: string): { files?: string[]; headline?: string } {
    const dir = join(this.opts.root, id);
    const out: { files?: string[]; headline?: string } = {};
    try {
      out.files = readdirSync(join(dir, "input")).sort();
      const r = JSON.parse(readFileSync(join(dir, "report.json"), "utf8")) as Report;
      out.headline = fillPlaceholders(r.summary.headline, r.facts);
    } catch {
      // No input folder, or no report yet.
    }
    return out;
  }
}
