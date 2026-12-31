// `aa start`, and what a double-click on the standalone binary runs: the server on a free local port, and the page in
// the person's own browser. A second start opens the page of the one already running.
import { spawn } from "node:child_process";

export const FIRST_PORT = 8080;
const TRIES = 10;

export interface StartDeps {
  /** Starts the server on a port. Rejects with a `code` of PORT_IN_USE when it is taken, NO_PERMISSION when it is refused. */
  readonly serve: (port: number) => Promise<string>;
  /** The version of the agentic-analytics that answers on a port, if one does. */
  readonly running: (port: number) => Promise<string | undefined>;
  readonly version: string;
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
      if ((await deps.running(port)) !== deps.version) continue;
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

/** What answers on a port, asked briefly: another program's reply, or none, is undefined. */
export async function runningVersion(port: number, f: typeof fetch = fetch): Promise<string | undefined> {
  try {
    const res = await f(`http://127.0.0.1:${port}/v1/health`, { signal: AbortSignal.timeout(1500), redirect: "error" });
    const body = (await res.json()) as { version?: unknown; checks?: { engine?: { ok?: unknown } } };
    return body.checks?.engine?.ok === true && typeof body.version === "string" ? body.version : undefined;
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
