// Where `aa` keeps jobs and logs. A clone keeps them in ./data, as before. The standalone binary may be started from
// anywhere (a double-click starts it in the home or downloads folder), so it keeps them in one per-user folder, unless
// the folder it runs in already holds jobs from an earlier version.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isStandalone } from "./standalone.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** The per-user data folder: XDG_DATA_HOME or ~/.local/share, ~/Library/Application Support on macOS, LOCALAPPDATA on Windows. */
export function userDataDir(env: Env, platform: NodeJS.Platform, home: string): string {
  if (platform === "win32") return join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "agentic-analytics", "data");
  if (platform === "darwin") return join(home, "Library", "Application Support", "agentic-analytics");
  return join(env.XDG_DATA_HOME ?? join(home, ".local", "share"), "agentic-analytics");
}

export function dataDir(
  env: Env = process.env,
  o: { readonly cwd?: string; readonly platform?: NodeJS.Platform; readonly home?: string } = {},
): string {
  if (env.AA_DATA_DIR) return env.AA_DATA_DIR;
  if (!isStandalone(env) || existsSync(join(o.cwd ?? process.cwd(), "data", "jobs"))) return "data";
  return userDataDir(env, o.platform ?? process.platform, o.home ?? homedir());
}
