// One owner per job folder, across processes (interfaces §1 Jobs). The holder writes its pid and host to `lock.json`
// and refreshes a heartbeat there. A lock whose process is gone is stale, and so is one of another host whose heartbeat
// has stopped: the next caller takes it over, so a crash never leaves a job stuck. A process that still runs on this host
// keeps its lock however long a large file blocks its heartbeat.
import { linkSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

export const LOCK_FILE = "lock.json";

export interface LockOptions {
  /** How often the holder refreshes its heartbeat. */
  readonly beatMs?: number;
  /** A heartbeat older than this is stale. Generous: parsing a large file can block the event loop for a while. */
  readonly staleMs?: number;
}

export interface LockOwner {
  readonly pid: number;
  readonly host: string;
}

interface Lock extends LockOwner {
  readonly at: string;
  readonly token: string;
  /** When the process started, as the system counts it: tells a live process from a later one with the same pid. */
  readonly start?: string;
}

const BEAT_MS = 5_000;
const STALE_MS = 120_000;

/** Tokens of the locks this process holds: a lock with our pid but not here is from an earlier run that had it. */
const held = new Set<string>();

const codeOf = (err: unknown) => (err instanceof Error && "code" in err ? err.code : undefined);

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process exists and belongs to someone else.
    return codeOf(err) === "EPERM";
  }
}

/**
 * The process's start time in clock ticks since boot, where the system tells it (Linux); else undefined. A process that
 * has ended and waits for its parent to notice ("Z", "X") has no start time left: "ended".
 */
function startOf(pid: number): string | undefined {
  try {
    // The name, in brackets, may hold spaces: the fields are counted after it. Start time is the 22nd of all.
    const fields = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)?.split(" ");
    return /^[ZX]/.test(fields?.[0] ?? "") ? "ended" : fields?.[19];
  } catch {
    return undefined;
  }
}

/** The live owner of the folder's lock, or undefined when there is none (or only a stale one). */
export function lockOwner(dir: string, o: LockOptions = {}): LockOwner | undefined {
  const path = join(dir, LOCK_FILE);
  const staleMs = o.staleMs ?? STALE_MS;
  let lock: Lock;
  try {
    lock = JSON.parse(readFileSync(path, "utf8")) as Lock;
  } catch (err) {
    if (codeOf(err) === "ENOENT") return undefined;
    // Unreadable: taken for being written right now if it is brand new, else for junk.
    try {
      return Date.now() - statSync(path).mtimeMs < BEAT_MS ? { pid: 0, host: "unknown" } : undefined;
    } catch {
      return undefined;
    }
  }
  const owner = { pid: lock.pid, host: lock.host };
  if (held.has(lock.token)) return owner;
  if (lock.host === hostname() && (lock.pid === process.pid || !alive(lock.pid))) return undefined;
  const silent = Date.now() - Date.parse(lock.at);
  if (lock.host === hostname() && lock.start !== undefined) {
    const start = startOf(lock.pid);
    if (start === lock.start) return owner;
    // Another process has the pid now. A fresh beat still counts: the holder may be in a container of the same host name.
    if (start !== undefined) return start !== "ended" && silent < 3 * BEAT_MS ? owner : undefined;
  }
  return silent < staleMs ? owner : undefined;
}

/** Writes the lock only if there is none; the content is whole from the first moment it can be read. */
function createLock(path: string, lock: Lock): boolean {
  const tmp = `${path}.${lock.token}.tmp`;
  writeFileSync(tmp, JSON.stringify(lock));
  try {
    linkSync(tmp, path);
    return true;
  } catch (err) {
    if (codeOf(err) === "EEXIST") return false;
    // A filesystem without hard links.
    try {
      writeFileSync(path, JSON.stringify(lock), { flag: "wx" });
      return true;
    } catch (again) {
      if (codeOf(again) === "EEXIST") return false;
      throw again;
    }
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Removes a stale lock and takes its place; a second directory keeps two processes from doing it at once. */
function takeOver(dir: string, path: string, lock: Lock, o: LockOptions): boolean {
  const guard = `${path}.takeover`;
  try {
    mkdirSync(guard);
  } catch (err) {
    if (codeOf(err) !== "EEXIST") throw err;
    // Left by a crash inside this very step: cleared once it is old, for the next caller.
    if (Date.now() - statSync(guard).mtimeMs > (o.staleMs ?? STALE_MS)) rmdirSync(guard);
    return false;
  }
  try {
    if (lockOwner(dir, o)) return false;
    rmSync(path, { force: true });
    return createLock(path, lock);
  } finally {
    rmdirSync(guard);
  }
}

/** Takes the folder's lock and keeps it alive; returns the release, or undefined when someone else holds it. */
export function acquireLock(dir: string, o: LockOptions = {}): (() => void) | undefined {
  const path = join(dir, LOCK_FILE);
  const start = startOf(process.pid);
  const lock: Lock = {
    pid: process.pid,
    host: hostname(),
    at: new Date().toISOString(),
    token: crypto.randomUUID(),
    ...(start === undefined ? {} : { start }),
  };
  if (!createLock(path, lock) && (lockOwner(dir, o) || !takeOver(dir, path, lock, o))) return undefined;
  held.add(lock.token);
  const mine = () => {
    try {
      return (JSON.parse(readFileSync(path, "utf8")) as Lock).token === lock.token;
    } catch {
      return false;
    }
  };
  const beat = setInterval(() => {
    if (!mine()) return;
    const tmp = `${path}.${lock.token}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ ...lock, at: new Date().toISOString() }));
      renameSync(tmp, path);
    } catch {
      // A full disk or a removed folder: the job itself reports that; the next beat tries again.
      rmSync(tmp, { force: true });
    }
  }, o.beatMs ?? BEAT_MS);
  // The beat must not keep a finished command alive.
  beat.unref();
  return () => {
    clearInterval(beat);
    if (mine()) rmSync(path, { force: true });
    held.delete(lock.token);
  };
}
