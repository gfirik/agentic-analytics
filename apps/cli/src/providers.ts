// The one way to ask a model provider whether it is there: `aa doctor` and the check before a job (preflight.ts) both
// use it, so they agree on what is broken. Each keeps its own wording and timeout. The key is never in a result.

export type ProviderTarget =
  | { readonly kind: "ollama"; readonly baseUrl: string }
  | { readonly kind: "openai-compatible"; readonly baseUrl: string; readonly keyEnv?: string | undefined };

export type ProbeResult =
  /** It answered; `models` are the names or ids it lists. */
  | { readonly state: "up"; readonly models: readonly string[] }
  /** A hosted endpoint that did not answer in time: some take long to list their models, so slow is not down. */
  | { readonly state: "slow" }
  /** A hosted endpoint that answered, but not with a model list; it may still serve the model calls. */
  | { readonly state: "no-list"; readonly reason: string }
  /** The key was refused: the job is certain to fail. */
  | { readonly state: "refused"; readonly reason: string }
  | { readonly state: "down"; readonly reason: string }
  /** The environment lacks the key, or a variable its address needs. */
  | { readonly state: "no-key" | "no-variable"; readonly variable: string };

export interface ProbeDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly fetch: typeof fetch;
  readonly timeoutMs?: number;
  /** False when only reachability matters: a hosted endpoint's list, which can be large, is not downloaded. */
  readonly listModels?: boolean;
}

/** Whether a job can be tried against a provider in this state. */
export const usable = (r: ProbeResult): boolean => r.state === "up" || r.state === "slow" || r.state === "no-list";

export const trimSlash = (url: string): string => url.replace(/\/+$/, "");

/** `:latest` is the tag Ollama adds to a name given without one. */
const tagged = (name: string) => (name.includes(":") ? name : `${name}:latest`);
export const ollamaHas = (models: readonly string[], model: string): boolean => models.map(tagged).includes(tagged(model));

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.cause instanceof Error ? `${err.message}: ${err.cause.message}` : err.message;
  return String(err);
}

const timedOut = (err: unknown) => err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");

export async function probeProvider(target: ProviderTarget, deps: ProbeDeps): Promise<ProbeResult> {
  const hosted = target.kind === "openai-compatible";
  const keyEnv = hosted ? target.keyEnv : undefined;
  const key = keyEnv ? deps.env[keyEnv] : undefined;
  if (keyEnv && !key) return { state: "no-key", variable: keyEnv };
  const unset = /\$\{([A-Z0-9_]+)\}/.exec(target.baseUrl)?.[1];
  if (unset) return { state: "no-variable", variable: unset };
  // A fetch error can quote the request's headers.
  const reasonOf = (err: unknown) => (key ? errorMessage(err).replaceAll(key, "<key>") : errorMessage(err));
  try {
    const res = await deps.fetch(`${trimSlash(target.baseUrl)}${hosted ? "/models" : "/api/tags"}`, {
      signal: AbortSignal.timeout(deps.timeoutMs ?? 2000),
      ...(key ? { headers: { authorization: `Bearer ${key}` } } : {}),
    });
    if (!res.ok) {
      await res.body?.cancel();
      const reason = `HTTP ${res.status}`;
      if (!hosted) return { state: "down", reason };
      return { state: res.status === 401 || res.status === 403 ? "refused" : "no-list", reason };
    }
    if (hosted && deps.listModels === false) {
      await res.body?.cancel();
      return { state: "up", models: [] };
    }
    const text = await res.text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      // Ollama always answers JSON: anything else is some other service on its port.
      if (!hosted) return { state: "down", reason: "not an Ollama answer" };
    }
    return { state: "up", models: hosted ? modelNames(body, "data", "id") : modelNames(body, "models", "name") };
  } catch (err) {
    if (hosted && timedOut(err)) return { state: "slow" };
    return { state: "down", reason: reasonOf(err) };
  }
}

function modelNames(body: unknown, listKey: string, nameKey: string): string[] {
  if (typeof body !== "object" || body === null) return [];
  const list = (body as Record<string, unknown>)[listKey];
  if (!Array.isArray(list)) return [];
  return list.flatMap((m: unknown) => {
    const v = typeof m === "object" && m !== null ? (m as Record<string, unknown>)[nameKey] : undefined;
    return typeof v === "string" ? [v] : [];
  });
}
