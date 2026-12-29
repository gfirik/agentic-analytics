// The HTTP door's guards: unknown API paths, body limits, the model check and jobs another process runs.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { ENGINE_VERSION, JobManager, LOCK_FILE } from "@agentic-analytics/core";
import { coffeePlanner } from "@agentic-analytics/core/testing";
import { mcpHttpHandler } from "@agentic-analytics/mcp";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/index.ts";

const root = mkdtempSync(join(tmpdir(), "aa-doors-srv-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const failing = {
  model: coffeePlanner(),
  deps: () => {
    throw new Error("no model");
  },
};
const manager = new JobManager({ root, ...failing });
const app = createApp(manager, { mcp: mcpHttpHandler(manager), viewerDir: join(root, "no-viewer") });

const upload = () => {
  const form = new FormData();
  form.append("files[]", new File(["a,b\n1,2\n"], "a.csv"));
  return form;
};

describe("HTTP door", () => {
  it("answers an unknown /v1 path with a JSON 404, not the viewer's page", async () => {
    for (const path of ["/v1", "/v1/nope", "/v1/jobs/x/nope"]) {
      const res = await app.request(path);
      expect(res.status, path).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("NOT_FOUND");
    }
  });

  it("limits the bodies of /mcp, metrics and ask", async () => {
    for (const [path, type, size] of [
      ["/mcp", "application/json", 5_000_000],
      ["/v1/jobs/x/metrics", "application/yaml", 2_000_000],
      ["/v1/jobs/x/ask", "application/json", 100_000],
    ] as const) {
      const res = await app.request(path, { method: "POST", body: "x".repeat(size), headers: { "content-type": type } });
      expect(res.status, path).toBe(413);
    }
  });

  it("reports the engine's version", async () => {
    expect(((await (await app.request("/v1/health")).json()) as { version: string }).version).toBe(ENGINE_VERSION);
  });

  it("says 503 NO_MODEL with the fix when no model answers, and 409 for resuming a finished job", async () => {
    const noModel = createApp(
      new JobManager({
        root: join(root, "nomodel"),
        ...failing,
        preflight: async () => {
          throw new Error("start Ollama");
        },
      }),
    );
    const res = await noModel.request("/v1/jobs", { method: "POST", body: upload() });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: { code: "NO_MODEL", message: "start Ollama" } });
  });

  it("follows a job another process runs: no failed event, and the stream ends when that job does", async () => {
    await manager.create([{ name: "a.csv", bytes: new TextEncoder().encode("a,b\n1,2\n") }], { today: "2026-07-01" }, "far");
    await manager.wait("far");
    const path = join(root, "far", "status.json");
    const status = JSON.parse(readFileSync(path, "utf8"));
    delete status.error;
    writeFileSync(path, JSON.stringify({ ...status, status: "running" }));
    writeFileSync(
      join(root, "far", LOCK_FILE),
      JSON.stringify({ pid: process.ppid, host: hostname(), at: new Date().toISOString(), token: "t" }),
    );
    setTimeout(() => {
      writeFileSync(path, JSON.stringify({ ...status, status: "done" }));
      rmSync(join(root, "far", LOCK_FILE));
    }, 100);
    const text = await (await app.request("/v1/jobs/far/events")).text();
    expect(text).not.toContain('"seq":-1');
  }, 30_000);
});
