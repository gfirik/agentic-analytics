// The viewer's API calls (interfaces §1). Events are read from the SSE endpoint with fetch (not EventSource), so a
// bearer token can be sent when the API requires one.
import type { ConfirmView, JobEvent } from "@agentic-analytics/schema";

export interface Api {
  about(): Promise<About>;
  createJob(files: readonly File[], options: Record<string, unknown>): Promise<string>;
  follow(jobId: string, onEvent: (e: JobEvent) => void, signal?: AbortSignal): Promise<void>;
  /** The confirm screen: metrics, column roles with evidence, table kinds and the business model (interfaces §5). */
  metrics(jobId: string): Promise<ConfirmView>;
  /** Confirms (a body with metrics) or revises (a body with roles only) and resumes or keeps waiting. */
  confirm(jobId: string, yaml: string): Promise<void>;
  /** Asks a finished job's questions again; a new report takes the old one's place. */
  reopen(jobId: string): Promise<void>;
  reportHtml(jobId: string): Promise<string>;
  jobs(): Promise<JobSummary[]>;
  status(jobId: string): Promise<JobSummary>;
  /** Continues a stopped job from its last completed stage. */
  resume(jobId: string): Promise<void>;
  remove(jobId: string): Promise<void>;
  ask(jobId: string, question: string): Promise<AskAnswer>;
}

/** What the page may say about where data goes (interfaces §1 `GET /v1/about`). */
export interface About {
  /** Whether an AI model is connected. Without one the report has the numbers and charts, and no written reasons or advice. */
  readonly ai: boolean;
  /** The hosted model providers that receive parts of the data; empty when everything stays on the machine. */
  readonly sends_to: readonly string[];
}

export interface JobSummary {
  readonly job_id: string;
  readonly status: string;
  readonly created_at?: string;
  readonly updated_at: string;
  readonly files?: readonly string[];
  readonly headline?: string;
  /** Made without an AI model: the report takes no questions. */
  readonly numbers_only?: boolean;
  readonly error?: { readonly code: string; readonly message: string };
}

export interface AskAnswer {
  /** The verified statements, numbers filled in. */
  readonly texts: readonly string[];
  readonly dropped: readonly unknown[];
  readonly notCovered?: string;
}

/** An API refusal, with the HTTP status and the error code the API sent. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** What the page shows for a failed call: a 401 asks for the token; anything else says what failed. */
export function errorText(err: unknown): string {
  if (err instanceof ApiError && err.status === 401) return "This page needs an access token. Paste it below.";
  return err instanceof Error ? err.message : String(err);
}

export function createApi(base = "", token?: string, f: typeof fetch = (u, i) => fetch(u, i)): Api {
  const call = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (token) headers.set("authorization", `Bearer ${token}`);
    const res = await f(`${base}${path}`, { ...init, headers });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
      throw new ApiError(res.status, body.error?.code ?? String(res.status), body.error?.message ?? res.statusText);
    }
    return res;
  };
  return {
    async createJob(files, options) {
      const form = new FormData();
      for (const file of files) form.append("files[]", file);
      form.append("options", JSON.stringify(options));
      return ((await (await call("/v1/jobs", { method: "POST", body: form })).json()) as { job_id: string }).job_id;
    },
    async follow(jobId, onEvent, signal) {
      const res = await call(`/v1/jobs/${encodeURIComponent(jobId)}/events`, { ...(signal ? { signal } : {}) });
      const reader = res.body?.getReader();
      if (!reader) return;
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (value) buffer += decoder.decode(value, { stream: true });
        let i = buffer.indexOf("\n\n");
        while (i >= 0) {
          const data = buffer
            .slice(0, i)
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trimStart())
            .join("\n");
          buffer = buffer.slice(i + 2);
          if (data) onEvent(JSON.parse(data) as JobEvent);
          i = buffer.indexOf("\n\n");
        }
        if (done) return;
      }
    },
    async metrics(jobId) {
      return (await call(`/v1/jobs/${encodeURIComponent(jobId)}/metrics`)).json();
    },
    async confirm(jobId, yaml) {
      await call(`/v1/jobs/${encodeURIComponent(jobId)}/metrics`, {
        method: "POST",
        body: yaml,
        headers: { "content-type": "application/yaml" },
      });
    },
    async reopen(jobId) {
      await call(`/v1/jobs/${encodeURIComponent(jobId)}/reopen`, { method: "POST" });
    },
    async reportHtml(jobId) {
      return (await call(`/v1/jobs/${encodeURIComponent(jobId)}/report?format=html`)).text();
    },
    async about() {
      return (await call("/v1/about")).json();
    },
    async jobs() {
      return (await call("/v1/jobs")).json();
    },
    async status(jobId) {
      return (await call(`/v1/jobs/${encodeURIComponent(jobId)}`)).json();
    },
    async resume(jobId) {
      await call(`/v1/jobs/${encodeURIComponent(jobId)}/resume`, { method: "POST" });
    },
    async remove(jobId) {
      await call(`/v1/jobs/${encodeURIComponent(jobId)}`, { method: "DELETE" });
    },
    async ask(jobId, question) {
      const res = await call(`/v1/jobs/${encodeURIComponent(jobId)}/ask`, {
        method: "POST",
        body: JSON.stringify({ question }),
        headers: { "content-type": "application/json" },
      });
      return res.json();
    },
  };
}
