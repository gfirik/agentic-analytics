// `aa start`, and what a double-click on the standalone binary runs: the server on a free local port, and the page in
// the person's own browser. A second start opens the page of the one already running.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const FIRST_PORT = 8080;
const TRIES = 10;

export interface StartDeps {
  /** Starts the server on a port. Rejects with a `code` of PORT_IN_USE when it is taken, NO_PERMISSION when it is refused. */
  readonly serve: (port: number) => Promise<string>;
  /** Whether what answers on a port is this person's own agentic-analytics, of this version. */
  readonly mine: (port: number) => Promise<boolean>;
  readonly open: (url: string) => void;
  readonly print: (line: string) => void;
}

/** Returns once the page is served; true when this process serves it, so it must stay alive. */
export async function start(deps: StartDeps, first = FIRST_PORT): Promise<boolean> {
  for (let port = first; port < first + TRIES; port++) {
    let url: string;
    try {
      url = await deps.serve(port);
    } catch (err) {
      const code = (err as { code?: string }).code;
      // Windows keeps whole ranges of ports for itself (Hyper-V, WSL, Docker) and refuses them.
      if (code === "NO_PERMISSION") continue;
      if (code !== "PORT_IN_USE") throw err;
      if (!(await deps.mine(port))) continue;
      const there = `http://127.0.0.1:${port}`;
      deps.print(`agentic-analytics is already running: ${there}`);
      deps.open(there);
      return false;
    }
    deps.print(`agentic-analytics is ready: ${url}`);
    deps.print("Your browser opens by itself. If it doesn't, open that address. Keep this window open while you work; close it to stop.");
    deps.open(url);
    return true;
  }
  throw new Error(`ports ${first} to ${first + TRIES - 1} are all in use or refused; close a program that uses one, or pass --port`);
}

/**
 * What tells this person's running copy from somebody else's on a shared computer: a name made up at each start and kept
 * in their own data folder. Without it a second start could open another account's page and hand it the files.
 */
export function ownRun(dir: string, version: string, f: typeof fetch = fetch) {
  const file = join(dir, "running.json");
  const id = randomUUID();
  return {
    id,
    /** Called once the server listens. */
    keep(): void {
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(file, JSON.stringify({ id }), { mode: 0o600 });
      } catch {
        // A folder that can't be written: a second start takes the next port instead.
      }
    },
    async mine(port: number): Promise<boolean> {
      let kept: unknown;
      try {
        kept = (JSON.parse(readFileSync(file, "utf8")) as { id?: unknown }).id;
      } catch {
        return false;
      }
      const there = await runningThere(port, f);
      return typeof kept === "string" && there?.instance === kept && there.version === version;
    },
  };
}

/** What answers on a port, asked briefly: another program's reply, or none, is undefined. */
export async function runningThere(port: number, f: typeof fetch = fetch): Promise<{ version: string; instance?: string } | undefined> {
  try {
    const res = await f(`http://127.0.0.1:${port}/v1/health`, { signal: AbortSignal.timeout(1500), redirect: "error" });
    const body = (await res.json()) as { version?: unknown; instance?: unknown; checks?: { engine?: { ok?: unknown } } };
    if (body.checks?.engine?.ok !== true || typeof body.version !== "string") return undefined;
    return { version: body.version, ...(typeof body.instance === "string" ? { instance: body.instance } : {}) };
  } catch {
    return undefined;
  }
}

/** The command that opens an address in the default browser. */
export function openCommand(platform: NodeJS.Platform, url: string): readonly [string, readonly string[]] {
  if (platform === "win32") return ["rundll32", ["url.dll,FileProtocolHandler", url]];
  return [platform === "darwin" ? "open" : "xdg-open", [url]];
}

/** Opens the default browser. A computer without one still has the printed address. */
export function openBrowser(url: string): void {
  const [command, args] = openCommand(process.platform, url);
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}
