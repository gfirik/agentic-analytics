// The in-process job runner every door uses (ARCHITECTURE §1, §6): jobs live in `<root>/<jobId>/`, run one at a
// time (concurrency 1 by default on CPU-only hosts), and stream their events to subscribers. The API, MCP server,
// CLI and Telegram bot are thin adapters over this class, so the same files give the same report through any door.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InputFile } from "@agentic-analytics/ingest";
import type { ModelClient } from "@agentic-analytics/models";
import type { RoleErrorCode } from "@agentic-analytics/profile";
import { fillPlaceholders } from "@agentic-analytics/report";
import { type ConfirmView, type JobEvent, type Report, STAGES, type Stage } from "@agentic-analytics/schema";
import { sql, Workspace } from "@agentic-analytics/store";
import { buildConfirmView, confirmJob } from "./confirm.ts";
import { cleanFileName } from "./file-name.ts";
import { type Answer, askJob, explainFact, type FactExplanation } from "./followup.ts";
import { type JobDeps, JobError, type JobOptions, runJob } from "./job.ts";
import { JobClaims } from "./job-claims.ts";
import { reopen } from "./jobmeta.ts";
import { ManagerError } from "./manager-error.ts";
import { about, type JobState, type JobStatus, readStatus, withoutListFields, writeStatus } from "./status-file.ts";

const ROLE_ERROR_CODES: readonly string[] = ["UNKNOWN_ROLE", "UNKNOWN_COLUMN", "UNKNOWN_BUSINESS_MODEL"] satisfies RoleErrorCode[];
const isRoleErrorCode = (code: string): code is RoleErrorCode => ROLE_ERROR_CODES.includes(code);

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
  private queue: Promise<void> = Promise.resolve();
  private readonly now: () => Date;
  private readonly claims = new JobClaims((id) => this.dir(id));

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

  private async check(options: StoredOptions): Promise<void> {
    if (options.numbersOnly) return;
    try {
      await this.opts.preflight?.(options);
    } catch (err) {
      throw new ManagerError("NO_MODEL", err instanceof Error ? err.message : String(err));
    }
  }

  /** Whether an AI model is set up and answers, so a report can have written reasons and advice. */
  async hasModel(): Promise<boolean> {
    return this.check({ today: this.now().toISOString().slice(0, 10), ...this.opts.defaults, numbersOnly: false }).then(
      () => true,
      () => false,
    );
  }

  private settle(id: string, s: JobStatus): void {
    for (const w of this.waiters.get(id) ?? []) w(s);
  }

  /** Records a change of the job's status, and tells whoever waits when it ends one. */
  private write(id: string, patch: Partial<JobStatus>): JobStatus {
    const next = withoutListFields(writeStatus(join(this.opts.root, id), id, patch, this.now().toISOString()));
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
      release = this.claims.hold(id);
      const used = new Set<string>();
      for (const [i, f] of files.entries()) {
        // File names come from uploads: a clean base name (file-name.ts), and never overwrite another file.
        let name = cleanFileName(f.name, `file-${i + 1}`);
        for (let n = 2; used.has(name.toLowerCase()); n++) name = cleanFileName(f.name, `file-${i + 1}`, ` (${n})`);
        used.add(name.toLowerCase());
        writeFileSync(join(dir, "input", name), f.bytes);
      }
      writeFileSync(join(dir, "options.json"), `${JSON.stringify(stored, null, 2)}\n`);
      s = this.write(id, { status: "queued", ...(stored.numbersOnly ? { numbers_only: true } : {}) });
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
    const release = this.claims.hold(id);
    this.claims.markActive(id);
    this.live.set(id, this.live.get(id) ?? history);
    // execute never rejects, so one broken job can't stall the queue.
    this.queue = this.queue.then(() => this.execute(id)).finally(release);
  }

  private async execute(id: string): Promise<void> {
    const dir = join(this.opts.root, id);
    const timings: Record<string, number> = {};
    try {
      const options = JSON.parse(readFileSync(join(dir, "options.json"), "utf8")) as StoredOptions;
      Object.assign(timings, readStatus(dir, id)?.timings ?? {});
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
      this.write(id, { status: "done", progress: 100, timings, ...about(dir) });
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
      this.claims.markIdle(id);
      // The events are in the job's DuckDB file; keep memory for running jobs only.
      this.live.delete(id);
    }
  }

  async status(id: string): Promise<JobStatus> {
    const dir = this.dir(id);
    let s = readStatus(dir, id);
    if (!s) throw new ManagerError("NOT_FOUND", `no job ${id}`);
    const unfinished = (x: JobStatus) => (x.status === "running" || x.status === "queued") && !this.claims.isActive(id);
    const abandoned = () => !this.claims.holds(id) && !this.claims.otherOwner(id);
    // Read again after finding no owner: a process that just finished writes its status before it lets go.
    if (unfinished(s) && abandoned()) s = readStatus(dir, id) ?? s;
    // A job no process is running any more (the server restarted mid-run) is reported as failed: resume it.
    if (unfinished(s) && abandoned())
      s = { ...s, status: "failed", error: { code: "INTERRUPTED", message: "the engine stopped while this job ran; resume it" } };
    return withoutListFields(s);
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
      if (this.claims.isActive(id)) return;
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
    const owner = this.claims.otherOwner(id);
    if (owner) throw this.claims.busy(id, owner);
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
    return this.claims.shared(id, () => this.openWorkspace(id, f));
  }

  private async openWorkspace<T>(id: string, f: (ws: Workspace) => Promise<T>): Promise<T> {
    const ws = await Workspace.open(join(this.dir(id), "job.duckdb"));
    try {
      return await f(ws);
    } finally {
      ws.close();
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
    return this.claims.exclusive(id, async () => {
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

  /** Puts a finished job back to its questions (what is the money, who bought what), to be answered another way. */
  async reopen(id: string): Promise<JobStatus> {
    return this.claims.exclusive(id, async () => {
      if (readStatus(this.dir(id), id)?.status !== "done") throw new ManagerError("NOT_READY", `job ${id} has no report to change yet`);
      await this.openWorkspace(id, reopen);
      return this.requeue(id);
    });
  }

  /** Continues a failed or interrupted job from its last completed stage. */
  async resume(id: string): Promise<JobStatus> {
    return this.claims.exclusive(id, async () => {
      if (readStatus(this.dir(id), id)?.status === "done")
        throw new ManagerError("FINISHED", `job ${id} is already finished; nothing to resume`);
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

  /** Queues a held job again with its history (called while the job is claimed). */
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

  /** The report and the data it was made from: a job being made again still has the report, but not that data. */
  private needsReport(id: string): void {
    const dir = this.dir(id);
    const status = readStatus(dir, id)?.status;
    if (!existsSync(join(dir, "report.json")) || (status && status !== "done"))
      throw new ManagerError("NOT_READY", `job ${id} has no finished report yet`);
  }

  /** `texts`: each claim with its numbers filled in, for doors that only print. */
  async ask(id: string, question: string): Promise<Answer & { readonly texts: string[] }> {
    return this.claims.shared(id, async () => {
      const dir = this.dir(id);
      this.needsReport(id);
      if (readStatus(dir, id)?.numbers_only)
        throw new ManagerError(
          "NO_MODEL",
          "this report was made without an AI model, so it can't answer questions; make it again with one",
        );
      const a = await askJob(dir, question, this.opts.model);
      return { ...a, texts: a.claims.map((c) => fillPlaceholders(c.text, a.facts)) };
    });
  }

  async explain(id: string, factId: string): Promise<FactExplanation> {
    return this.claims.shared(id, async () => {
      const dir = this.dir(id);
      this.needsReport(id);
      try {
        return await explainFact(dir, factId);
      } catch (err) {
        if (err instanceof Error && "code" in err && err.code === "UNKNOWN_FACT") throw new ManagerError("NOT_FOUND", err.message);
        throw err;
      }
    });
  }

  async delete(id: string): Promise<void> {
    // Not while a confirm, resume or read has the job's file open: removing it under them fails them midway.
    await this.claims.exclusive(id, async () => {
      rmSync(this.dir(id), { recursive: true, force: true });
      this.live.delete(id);
    });
  }

  /** Newest first, with each job's file names and, once it has a report, its headline. */
  async list(): Promise<JobStatus[]> {
    const ids = readdirSync(this.opts.root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && ID.test(d.name) && existsSync(join(this.opts.root, d.name, "status.json")))
      .map((d) => d.name);
    const jobs = await Promise.all(
      ids.map(async (id) => {
        const s = await this.status(id);
        const dir = join(this.opts.root, id);
        return { ...s, ...about(dir, readStatus(dir, id)) };
      }),
    );
    return jobs.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.job_id.localeCompare(a.job_id));
  }
}
