// One owner per job across processes: a pid and heartbeat lock in the job folder (interfaces §1 Jobs).
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { hashEmbedder } from "@agentic-analytics/retrieval";
import { afterAll, describe, expect, it } from "vitest";
import { acquireLock, LOCK_FILE } from "../src/lock.ts";
import { JobManager } from "../src/manager.ts";
import { coffeePlanner } from "../testing/coffee-planner.ts";

const root = mkdtempSync(join(tmpdir(), "aa-lock-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const model = coffeePlanner();
const csv = [{ name: "a.csv", bytes: new TextEncoder().encode("a,b\n1,2\n") }];
const manager = (dir: string, extra: object = {}) =>
  new JobManager({
    root: dir,
    model,
    deps: () => {
      throw new Error("no model");
    },
    pollMs: 10,
    ...extra,
  });
const fresh = () => mkdtempSync(join(root, "r-"));

/** A job another process runs: status "running" and a lock that process holds. */
async function foreignJob(lock: { pid: number; host?: string; at?: string; start?: string }) {
  const dir = fresh();
  const m = manager(dir);
  await m.create(csv, { today: "2026-07-01" }, "j");
  await m.wait("j");
  const status = JSON.parse(readFileSync(join(dir, "j", "status.json"), "utf8"));
  delete status.error;
  writeFileSync(join(dir, "j", "status.json"), JSON.stringify({ ...status, status: "running" }));
  writeFileSync(join(dir, "j", LOCK_FILE), JSON.stringify({ host: hostname(), at: new Date().toISOString(), token: "other", ...lock }));
  return { dir, m };
}
// The parent of the test worker: alive for the whole test, and not this process.
const LIVE = process.ppid;
const DEAD = 2 ** 22 + 12345;

describe("a job another process holds", () => {
  it("is shown as running, and is not deleted, resumed, confirmed or read", async () => {
    const { dir, m } = await foreignJob({ pid: LIVE });
    expect((await m.status("j")).status).toBe("running");
    expect((await m.list())[0]?.status).toBe("running");
    for (const op of [() => m.delete("j"), () => m.resume("j"), () => m.confirm("j", "metrics: []\n"), () => m.ask("j", "why?")])
      await expect(op()).rejects.toMatchObject({ code: "BUSY", message: expect.stringContaining(`process ${LIVE}`) });
    expect(existsSync(join(dir, "j", "status.json"))).toBe(true);
  });

  it("wait follows it through the status file until the other process ends it", async () => {
    const { dir, m } = await foreignJob({ pid: LIVE });
    const waiting = m.wait("j");
    setTimeout(() => {
      const path = join(dir, "j", "status.json");
      writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), status: "done" }));
      rmSync(join(dir, "j", LOCK_FILE));
    }, 40);
    expect((await waiting).status).toBe("done");
  });

  it("wait settles as interrupted when the other process dies", async () => {
    const { dir, m } = await foreignJob({ pid: LIVE });
    const waiting = m.wait("j");
    setTimeout(() => rmSync(join(dir, "j", LOCK_FILE)), 40);
    expect(await waiting).toMatchObject({ status: "failed", error: { code: "INTERRUPTED" } });
  });

  it.each([
    ["a dead process", { pid: DEAD }],
    ["a silent heartbeat", { pid: LIVE, at: "2026-01-01T00:00:00.000Z" }],
    ["a silent heartbeat on another host", { pid: LIVE, host: "elsewhere", at: "2026-01-01T00:00:00.000Z" }],
    ["our own pid from an earlier run (a restarted container)", { pid: process.pid }],
  ])("recovers a stale lock left by %s", async (_name, lock) => {
    const { m } = await foreignJob(lock);
    expect(await m.status("j")).toMatchObject({ status: "failed", error: { code: "INTERRUPTED" } });
    await m.delete("j");
    expect(await m.list()).toEqual([]);
  });

  it.runIf(existsSync("/proc/self/stat"))(
    "a live process keeps its job through a long silence, a later one with its pid does not",
    async () => {
      const at = "2026-01-01T00:00:00.000Z";
      const start = readFileSync(`/proc/${LIVE}/stat`, "utf8").split(") ").at(-1)?.split(" ")[19] ?? "";
      const { m } = await foreignJob({ pid: LIVE, at, start });
      expect((await m.status("j")).status).toBe("running");
      await expect(m.delete("j")).rejects.toMatchObject({ code: "BUSY" });
      const reused = await foreignJob({ pid: LIVE, at, start: "1" });
      expect((await reused.m.status("j")).status).toBe("failed");
    },
  );

  it("a live process on another host keeps its job", async () => {
    const { m } = await foreignJob({ pid: DEAD, host: "elsewhere" });
    expect((await m.status("j")).status).toBe("running");
    await expect(m.delete("j")).rejects.toMatchObject({ code: "BUSY" });
  });
});

describe("the lock itself", () => {
  it("has one holder, beats while held, and is removed on release", async () => {
    const dir = fresh();
    const release = acquireLock(dir, { beatMs: 5 });
    expect(release).toBeDefined();
    expect(acquireLock(dir)).toBeUndefined();
    const at = () => JSON.parse(readFileSync(join(dir, LOCK_FILE), "utf8")).at as string;
    const first = at();
    await new Promise((r) => setTimeout(r, 30));
    expect(at() > first).toBe(true);
    release?.();
    expect(existsSync(join(dir, LOCK_FILE))).toBe(false);
  });
});

describe("a job that can't record its end", () => {
  it("still settles its waiters when the job folder disappears mid-run", async () => {
    const dir = fresh();
    const m = new JobManager({
      root: dir,
      model,
      deps: () => ({ model: coffeePlanner(), embedder: hashEmbedder() }),
    });
    await m.create(csv, { today: "2026-07-01" }, "gone");
    const waiting = m.wait("gone");
    await m.subscribe("gone", () => {}).catch(() => undefined);
    setTimeout(() => rmSync(join(dir, "gone"), { recursive: true, force: true }), 1);
    const s = await waiting;
    expect(["failed", "done"]).toContain(s.status);
  }, 120_000);
});

describe("finished jobs", () => {
  it("resume says the job is finished instead of queueing it again", async () => {
    const dir = fresh();
    const m = manager(dir);
    await m.create(csv, { today: "2026-07-01" }, "f");
    await m.wait("f");
    const path = join(dir, "f", "status.json");
    const s = JSON.parse(readFileSync(path, "utf8"));
    delete s.error;
    writeFileSync(path, JSON.stringify({ ...s, status: "done" }));
    await expect(m.resume("f")).rejects.toMatchObject({ code: "FINISHED" });
    expect((await m.status("f")).status).toBe("done");
  });
});

describe("the preflight hook", () => {
  it("refuses create and resume before anything is written or queued", async () => {
    const dir = fresh();
    let ok = false;
    const m = manager(dir, {
      preflight: async () => {
        if (!ok) throw new Error("no model: start Ollama");
      },
    });
    await expect(m.create(csv, { today: "2026-07-01" }, "p")).rejects.toMatchObject({
      code: "NO_MODEL",
      message: "no model: start Ollama",
    });
    expect(existsSync(join(dir, "p"))).toBe(false);
    ok = true;
    await m.create(csv, { today: "2026-07-01" }, "p");
    await m.wait("p");
    ok = false;
    await expect(m.resume("p")).rejects.toMatchObject({ code: "NO_MODEL" });
  });
});

describe("job lists", () => {
  it("newest first, with file names and the headline filled with its facts", async () => {
    const dir = fresh();
    let t = Date.parse("2026-07-01T00:00:00.000Z");
    const tick = () => {
      t += 60_000;
      return new Date(t);
    };
    const m = manager(dir, { now: tick });
    await m.create(csv, { today: "2026-07-01" }, "a-old");
    await m.wait("a-old");
    await m.create([...csv, { name: "b.csv", bytes: new TextEncoder().encode("a,b\n1,2\n") }], { today: "2026-07-01" }, "b-new");
    await m.wait("b-new");
    writeFileSync(
      join(dir, "b-new", "report.json"),
      JSON.stringify({
        summary: { headline: "Revenue fell {{N1}}" },
        facts: [{ id: "N1", value: 12.5, unit: "percent", label: "x", computation: { kind: "function" }, citations: [] }],
      }),
    );
    const list = await m.list();
    expect(list.map((j) => j.job_id)).toEqual(["b-new", "a-old"]);
    expect(list[0]).toMatchObject({ files: ["a.csv", "b.csv"], headline: "Revenue fell 12.5%" });
  });
});
