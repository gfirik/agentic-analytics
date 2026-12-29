// Who may touch a job: the queue that runs it, a confirm or resume that holds it, or any number of reads of its
// DuckDB file, in this process; and one owner per job across processes (lock.ts).

import { acquireLock, type LockOwner, lockOwner } from "./lock.ts";
import { ManagerError } from "./manager-error.ts";

export class JobClaims {
  /** Jobs queued or running here. */
  private readonly active = new Set<string>();
  /**
   * Jobs a confirm or resume holds between its BUSY check and enqueue: the call awaits the job's DuckDB file in
   * between, and a second call (or a read of that file) passing the check in that gap would run the job twice.
   */
  private readonly claimed = new Set<string>();
  /** Reads of a job's DuckDB file in progress (metrics, events, ask, explain), by job: a confirm or resume waits for none. */
  private readonly readers = new Map<string, number>();
  /** The cross-process locks held here, counted: a queued job, a confirm and a read may overlap. */
  private readonly locks = new Map<string, { release: () => void; n: number }>();

  /** `dirOf`: the job's folder; throws for an unknown id. */
  constructor(private readonly dirOf: (id: string) => string) {}

  /** Takes (or shares) the job's lock; BUSY when another process has it. */
  hold(id: string): () => void {
    let lock = this.locks.get(id);
    if (!lock) {
      const dir = this.dirOf(id);
      const release = acquireLock(dir);
      if (!release) throw this.busy(id, lockOwner(dir));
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

  markActive(id: string): void {
    this.active.add(id);
  }

  markIdle(id: string): void {
    this.active.delete(id);
  }

  isActive(id: string): boolean {
    return this.active.has(id);
  }

  /** Whether this process holds the job's lock. */
  holds(id: string): boolean {
    return this.locks.has(id);
  }

  /** The other process that owns the job, if one does. */
  otherOwner(id: string): LockOwner | undefined {
    return this.holds(id) ? undefined : lockOwner(this.dirOf(id));
  }

  busy(id: string, owner?: LockOwner): ManagerError {
    const who = owner?.pid ? ` in another process (process ${owner.pid} on ${owner.host}); wait for it, or stop it` : "";
    return new ManagerError("BUSY", `job ${id} is running${who}`);
  }

  /** Runs a read of the job's file; BUSY while the job runs or a confirm or resume holds it. Reads may overlap. */
  async shared<T>(id: string, f: () => Promise<T>): Promise<T> {
    this.dirOf(id);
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
   * Holds the job for a confirm, resume or delete: the check and the claim happen in one synchronous step, so a second
   * call is BUSY. `f` starts at once; it either marks the job active before the claim is released or leaves it idle.
   */
  async exclusive<T>(id: string, f: () => Promise<T>): Promise<T> {
    this.dirOf(id);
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
}
