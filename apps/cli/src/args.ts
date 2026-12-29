// Checks on the command line and one plain line for each error: an ordinary mistake never prints a stack trace.
import { stripVTControlCharacters } from "node:util";
import { ManagerError } from "@agentic-analytics/core";
import { ModelError } from "@agentic-analytics/models";

/** The part of a citty command definition these checks read. */
export interface CommandShape {
  readonly args?: Readonly<Record<string, { readonly type?: string }>>;
  readonly subCommands?: Readonly<Record<string, unknown>>;
}

const camel = (s: string) => s.replace(/-(\w)/g, (_, c: string) => c.toUpperCase());

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next.push(Math.min((row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length] ?? 0;
}

/** The nearest of `names`, unless none is near enough to be what was meant. */
function closest(word: string, names: readonly string[]): string | undefined {
  const [best] = [...names].sort((a, b) => distance(word, a) - distance(word, b));
  return best && distance(word, best) <= Math.max(1, Math.floor(best.length / 3)) ? best : undefined;
}

/** What is wrong with the command line (an unknown command or option), or undefined. */
export function argsProblem(main: CommandShape, raw: readonly string[]): string | undefined {
  let command = main;
  let rest = [...raw];
  const path = ["aa"];
  while (command.subCommands) {
    const names = Object.keys(command.subCommands);
    const [name, ...after] = rest;
    if (name === undefined || name.startsWith("-"))
      return path.length === 1
        ? `give a command: ${names.join(", ")} (see aa --help)`
        : `${path.join(" ")} needs a command: ${names.join(", ")}`;
    if (!Object.hasOwn(command.subCommands, name)) {
      const near = closest(name, names);
      return `unknown command "${name}"; ${near ? `did you mean "${near}"?` : `the commands are ${names.join(", ")}`}`;
    }
    command = command.subCommands[name] as CommandShape;
    path.push(name);
    rest = after;
  }
  const options = Object.entries(command.args ?? {}).filter(([, a]) => a.type !== "positional");
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i] as string;
    if (token === "--") break;
    if (!token.startsWith("-") || token === "-") continue;
    const flag = token.replace(/^-{1,2}/, "").split("=")[0] as string;
    // One dash takes one letter: a longer name there is read as single letters and silently ignored.
    const spelled = token.startsWith("--") || flag.length === 1;
    const found = spelled
      ? options.find(([k, a]) => camel(k) === camel(flag) || (a.type === "boolean" && camel(`no-${k}`) === camel(flag)))
      : undefined;
    if (!found) {
      const names = options.map(([k]) => k);
      const near = closest(flag, names);
      const hint = near ? `did you mean --${near}?` : names.length ? `it takes --${names.join(", --")}` : "it takes no options";
      return `unknown option ${token.split("=")[0]} for ${path.join(" ")}; ${hint}`;
    }
    // A string option's value is the next word, even when it starts with a dash.
    if (found[1].type !== "boolean" && !token.includes("=")) i++;
  }
  return undefined;
}

/** `--currency` takes what the API takes. */
export function currencyProblem(raw: string | undefined): string | undefined {
  if (raw === undefined || /^[A-Za-z]{3}$/.test(raw)) return undefined;
  return `--currency must be a three-letter code such as USD, not "${raw}"`;
}

export function portProblem(raw: string): string | undefined {
  return /^\d+$/.test(raw) && Number(raw) <= 65_535 ? undefined : `the port must be a number from 0 to 65535, not "${raw}"`;
}

/** An error as one line that says what to do next. */
export function errorLine(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const code = "code" in err ? err.code : undefined;
  const path = "path" in err ? String(err.path) : "";
  if (code === "ENOENT" && path) return `no such file or folder: ${path}`;
  if ((code === "EACCES" || code === "EPERM") && path) return `no permission to use ${path}`;
  const line = stripVTControlCharacters(err.message.split("\n")[0] ?? "");
  if (err instanceof ManagerError && err.code === "NOT_FOUND" && line.startsWith("no job"))
    return `${line} (list jobs with \`aa jobs ls\`)`;
  if (err instanceof ManagerError && err.code === "NOT_READY") return `${line} (\`aa jobs ls\` shows where it stands)`;
  if (err instanceof ModelError && ["PROVIDER", "TIMEOUT", "MISSING_KEY"].includes(err.code))
    return `the model did not answer (${line}). Run \`aa doctor\` to check your setup.`;
  return line;
}
