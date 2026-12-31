// `aa start` and the binary's data folder: what a double-click does, without a server or a browser.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { dataDir, openedSettings } from "../src/home.ts";
import { openCommand, ownRun, runningThere, start } from "../src/start.ts";

const taken = () => Promise.reject(Object.assign(new Error("in use"), { code: "PORT_IN_USE" }));
const setup = (busy: Record<number, boolean>) => {
  const opened: string[] = [];
  const lines: string[] = [];
  const deps = {
    serve: vi.fn((port: number) => (port in busy ? taken() : Promise.resolve(`http://127.0.0.1:${port}`))),
    mine: async (port: number) => busy[port] === true,
    open: (u: string) => void opened.push(u),
    print: (l: string) => void lines.push(l),
  };
  return { deps, opened, lines };
};

describe("start", () => {
  it("serves on the first free port and opens it", async () => {
    const { deps, opened, lines } = setup({ 8080: false });
    expect(await start(deps)).toBe(true);
    expect(opened).toEqual(["http://127.0.0.1:8081"]);
    expect(lines[0]).toContain("http://127.0.0.1:8081");
  });

  it("a second start opens the page of the one already running, but not somebody else's or another version's", async () => {
    const same = setup({ 8080: true });
    expect(await start(same.deps)).toBe(false);
    expect(same.opened).toEqual(["http://127.0.0.1:8080"]);
    const other = setup({ 8080: false });
    expect(await start(other.deps)).toBe(true);
    expect(other.opened).toEqual(["http://127.0.0.1:8081"]);
  });

  it("says so when every port is taken, and passes any other failure on", async () => {
    const all = setup(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [8080 + i, false])));
    await expect(start(all.deps)).rejects.toThrow("ports 8080 to 8089 are all in use");
    const { deps } = setup({});
    await expect(start({ ...deps, serve: () => Promise.reject(new Error("no permission")) })).rejects.toThrow("no permission");
  });

  it("a port the system refuses (Windows keeps ranges of them) is passed over", async () => {
    const { deps, opened } = setup({});
    const refused = Object.assign(new Error("no permission"), { code: "NO_PERMISSION" });
    const serve = (port: number) => (port < 8082 ? Promise.reject(refused) : Promise.resolve(`http://127.0.0.1:${port}`));
    expect(await start({ ...deps, serve })).toBe(true);
    expect(opened).toEqual(["http://127.0.0.1:8082"]);
  });

  it("only an agentic-analytics answer counts as running", async () => {
    const says = (body: unknown) => (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
    expect(await runningThere(1, says({ version: "2", instance: "a", checks: { engine: { ok: true } } }))).toEqual({
      version: "2",
      instance: "a",
    });
    expect(await runningThere(1, says({ version: "2" }))).toBeUndefined();
    expect(await runningThere(1, (async () => new Response("<html>")) as unknown as typeof fetch)).toBeUndefined();
  });

  it("knows its own run from another person's on the same computer", async () => {
    const [ada, ben] = [mkdtempSync(join(tmpdir(), "aa-own-")), mkdtempSync(join(tmpdir(), "aa-own-"))];
    let answers = "";
    const f = (async () =>
      new Response(JSON.stringify({ version: "2", instance: answers, checks: { engine: { ok: true } } }))) as unknown as typeof fetch;
    const first = ownRun(ada, "2", f);
    first.keep();
    answers = first.id;
    expect(await ownRun(ada, "2", f).mine(8080)).toBe(true);
    expect(await ownRun(ada, "3", f).mine(8080)).toBe(false);
    expect(await ownRun(ben, "2", f).mine(8080)).toBe(false);
    for (const dir of [ada, ben]) rmSync(dir, { recursive: true, force: true });
  });

  it("the opened binary reads settings from the person's own folder only", () => {
    const env = { AA_STANDALONE: "1" };
    const o = { platform: "linux" as const, home: "/home/ada" };
    const own = join("/home/ada", ".local", "share", "agentic-analytics");
    expect(openedSettings([], env, o)).toBe(own);
    expect(openedSettings(["start", "--port", "9000"], env, o)).toBe(own);
    expect(openedSettings(["doctor"], env, o)).toBeUndefined();
    expect(openedSettings([], {}, o)).toBeUndefined();
  });

  it("opens the browser without a shell on every system", () => {
    for (const p of ["linux", "darwin", "win32"] as const) {
      const [command, args] = openCommand(p, "http://127.0.0.1:8080");
      expect(["xdg-open", "open", "rundll32"]).toContain(command);
      expect(args.at(-1)).toBe("http://127.0.0.1:8080");
    }
  });
});

describe("the data folder", () => {
  const cwd = mkdtempSync(join(tmpdir(), "aa-home-"));
  afterAll(() => rmSync(cwd, { recursive: true, force: true }));
  const binary = { AA_STANDALONE: "1" };
  const at = (platform: NodeJS.Platform) => ({ cwd, platform, home: "/home/u" });

  it("is ./data in a clone and one folder per user in the binary; AA_DATA_DIR wins", () => {
    expect(dataDir({}, at("linux"))).toBe("data");
    expect(dataDir(binary, at("linux"))).toBe("/home/u/.local/share/agentic-analytics");
    expect(dataDir({ ...binary, XDG_DATA_HOME: "/x" }, at("linux"))).toBe("/x/agentic-analytics");
    expect(dataDir(binary, at("darwin"))).toBe("/home/u/Library/Application Support/agentic-analytics");
    expect(dataDir({ ...binary, AA_DATA_DIR: "/d" }, at("linux"))).toBe("/d");
  });

  it("stays in a folder that already holds jobs from an earlier version", () => {
    mkdirSync(join(cwd, "data", "jobs"), { recursive: true });
    expect(dataDir(binary, at("linux"))).toBe("data");
  });
});
