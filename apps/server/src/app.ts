// The HTTP door (interfaces §1): Hono with zod-openapi, so `/openapi.json` is generated from the same schemas that
// validate requests. Every route is a thin call into the job manager; no engine logic lives here.
import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, normalize, resolve, sep } from "node:path";
import { ENGINE_VERSION, type JobManager, ManagerError } from "@agentic-analytics/core";
import { ConfirmView, CURRENCY_CODE, isCalendarDate, MAX_OBJECTIVE, SAME_COLUMNS } from "@agentic-analytics/schema";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { relayEvents } from "./relay.ts";

export interface ServerOptions {
  /** Bearer token for every route except health and the OpenAPI spec (API_TOKEN); none means no auth (localhost). */
  readonly token?: string;
  /** Today's date for new jobs (default: the current date). */
  readonly today?: () => string;
  /** Extra availability checks for /v1/health (model, search, Docling); the engine and DuckDB are always reported. */
  readonly health?: () => Promise<Record<string, { ok: boolean; detail?: string }>>;
  /** The hosted model providers that receive parts of the data (`GET /v1/about`); none when the models are local. */
  readonly sendsTo?: readonly string[];
  /** MCP over streamable HTTP, mounted at /mcp. */
  readonly mcp?: (req: Request) => Promise<Response>;
  /** The built viewer (apps/viewer/dist), served at `/`. */
  readonly viewerDir?: string;
  /** The same files in memory, by path (`index.html`, `assets/…`): the standalone binary carries them inside itself. */
  readonly viewerFiles?: ReadonlyMap<string, Uint8Array>;
  /**
   * Host names the API answers to (default: localhost, 127.0.0.1, ::1). A request whose Host or Origin names
   * another host is refused (403), so a web page rebound to 127.0.0.1 by DNS can't read jobs or call /mcp.
   */
  readonly allowedHosts?: readonly string[];
  /** Upload limit in bytes (default 200 MB). */
  readonly maxUpload?: number;
  readonly version?: string;
  /** What `/v1/health` names this run by: `aa start` knows its own server by it. */
  readonly instance?: string;
  /** Receives an unexpected error; the client only gets a generic 500 (the message can name paths or SQL). */
  readonly onError?: (err: unknown) => void;
}

/** Reads the viewer's files from its build folder; a folder or a missing file is undefined. */
const fromDir = (dir: string) => (name: string) => {
  const file = resolve(dir, name);
  if (!file.startsWith(resolve(dir) + sep)) return undefined;
  return existsSync(file) && statSync(file).isFile() ? readFileSync(file) : undefined;
};

const JobId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/)
  .openapi({ param: { name: "id", in: "path" }, example: "job-20260701090000-a1b2c3" });
const Problem = z.object({ error: z.object({ code: z.string(), message: z.string() }) }).openapi("Problem");
const Status = z
  .object({
    job_id: z.string(),
    status: z.enum(["queued", "running", "awaiting_confirmation", "done", "failed"]),
    stage: z.string().optional(),
    progress: z.number(),
    created_at: z.string(),
    updated_at: z.string(),
    timings: z.record(z.string(), z.number()),
    error: z.object({ code: z.string(), message: z.string(), stage: z.string().optional() }).optional(),
    files: z.array(z.string()).optional(),
    headline: z.string().optional(),
    numbers_only: z.boolean().optional().openapi({ description: "Made without a model: the report takes no questions" }),
  })
  .openapi("JobStatus");
export const JobOptionsBody = z
  .object({
    web: z.boolean().optional(),
    objective: z.string().max(MAX_OBJECTIVE).optional(),
    /** `when_plain`: go on without the questions when the files can be read in only one way. */
    auto_confirm: z.union([z.boolean(), z.literal("when_plain")]).optional(),
    small_model: z.boolean().optional(),
    same_columns: z.enum(SAME_COLUMNS).optional().openapi({
      description:
        "Files with the same columns: `add` reads them as one table, `separate` measures one and says so. Left out: added when nothing speaks against it, else the report asks",
    }),
    numbers_only: z
      .boolean()
      .optional()
      .openapi({ description: "Run without a model: every number, driver and chart, no explanations, recommendations or documents" }),
    currency: z.string().regex(CURRENCY_CODE).optional(),
    // The pattern goes into the OpenAPI spec; the refine also refuses dates not on the calendar (2026-02-30).
    today: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine(isCalendarDate, "not a calendar date (YYYY-MM-DD)")
      .optional(),
  })
  .strict()
  .openapi("JobOptions");
const problems = {
  400: { description: "Bad request", content: { "application/json": { schema: Problem } } },
  404: { description: "No such job or fact", content: { "application/json": { schema: Problem } } },
  409: { description: "The job is running, finished, or not ready", content: { "application/json": { schema: Problem } } },
  503: { description: "No model answers", content: { "application/json": { schema: Problem } } },
};
const json = <T extends z.ZodType>(schema: T, description: string) => ({ description, content: { "application/json": { schema } } });

const STATUS: Record<ManagerError["code"], 400 | 404 | 409 | 503> = {
  BAD_REQUEST: 400,
  UNKNOWN_ROLE: 400,
  UNKNOWN_COLUMN: 400,
  UNKNOWN_BUSINESS_MODEL: 400,
  NOT_FOUND: 404,
  BUSY: 409,
  NOT_READY: 409,
  FINISHED: 409,
  NO_MODEL: 503,
};
/** Body limits for the routes that take text: far above any real request, far below what could fill memory. */
const MAX_MCP = 4 * 1024 * 1024;
const MAX_YAML = 1024 * 1024;
const MAX_QUESTION_BODY = 64 * 1024;
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

export function createApp(manager: JobManager, o: ServerOptions = {}): OpenAPIHono {
  const app = new OpenAPIHono({
    defaultHook: (result, c) => {
      if (!result.success)
        return c.json(
          { error: { code: "BAD_REQUEST", message: result.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ") } },
          400,
        );
    },
  });
  const today = o.today ?? (() => new Date().toISOString().slice(0, 10));

  app.onError((err, c) => {
    if (err instanceof ManagerError) return c.json({ error: { code: err.code, message: err.message } }, STATUS[err.code]);
    // Hono's own refusals (413 from the upload limit, 415 from the media-type check) keep their status: a client must
    // tell "too big" from "server broken", and they are not internal errors.
    if (err instanceof HTTPException && err.status < 500) {
      const code = err.status === 413 ? "TOO_LARGE" : err.status === 415 ? "UNSUPPORTED_MEDIA_TYPE" : "BAD_REQUEST";
      return c.json({ error: { code, message: err.message || code.toLowerCase().replace(/_/g, " ") } }, err.status);
    }
    o.onError?.(err);
    return c.json({ error: { code: "INTERNAL", message: "internal error (details are in the server log)" } }, 500);
  });

  // DNS-rebinding guard (security §4): only the hosts this server is meant to be reached by.
  const hosts = new Set(["localhost", "127.0.0.1", "[::1]", "::1", ...(o.allowedHosts ?? []).map((h) => h.toLowerCase())]);
  const urlOf = (v: string) => {
    try {
      return new URL(v.includes("://") ? v : `http://${v}`);
    } catch {
      return undefined;
    }
  };
  const hostOf = (v: string) => urlOf(v)?.hostname.toLowerCase() ?? "";
  // Another program's page on this machine is another origin: it may not start, resume or delete jobs. A host named in
  // AA_ALLOWED_HOSTS may, since a proxy in front can change the Host header.
  const named = new Set((o.allowedHosts ?? []).map((h) => h.toLowerCase()));
  const sameOrigin = (origin: string, host: string) => named.has(hostOf(origin)) || urlOf(origin)?.host === urlOf(host)?.host;
  app.use("*", async (c, next) => {
    const host = c.req.header("host") ?? new URL(c.req.url).host;
    const origin = c.req.header("origin");
    // An opaque origin ("null": sandboxed frames, data: pages) may read nothing and change nothing.
    const writes = c.req.method !== "GET" && c.req.method !== "HEAD";
    const foreign =
      origin !== undefined && (origin === "null" ? writes : !hosts.has(hostOf(origin)) || (writes && !sameOrigin(origin, host)));
    if (!hosts.has(hostOf(host)) || foreign)
      return c.json({ error: { code: "FORBIDDEN_HOST", message: "this host or origin is not allowed (set AA_ALLOWED_HOSTS)" } }, 403);
    await next();
  });

  const expected = o.token ? new TextEncoder().encode(`Bearer ${o.token}`) : undefined;
  /** True when no token is configured, or the request carries it (compared in constant time). */
  const authorized = (c: Context) => {
    if (!expected) return true;
    const got = new TextEncoder().encode(c.req.header("authorization") ?? "");
    return got.length === expected.length && timingSafeEqual(got, expected);
  };
  if (o.token) {
    const guard = async (c: Context, next: () => Promise<void>) => {
      if (!authorized(c)) return c.json({ error: { code: "UNAUTHORIZED", message: "a bearer token is required" } }, 401);
      await next();
    };
    app.use("/v1/jobs/*", guard);
    app.use("/v1/jobs", guard);
    app.use("/mcp", guard);
    app.use("/v1/about", guard);
  }
  app.use("/mcp", bodyLimit({ maxSize: MAX_MCP }));
  app.openAPIRegistry.registerComponent("securitySchemes", "bearer", { type: "http", scheme: "bearer" });

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/jobs",
      summary: "Start a job on uploaded files",
      middleware: [bodyLimit({ maxSize: o.maxUpload ?? 200 * 1024 * 1024 })] as const,
      request: {
        body: {
          content: {
            "multipart/form-data": {
              schema: z.object({
                // Documented as binary strings; the handler reads the File objects itself (one file or many).
                "files[]": z.custom<File | File[]>().openapi({ type: "array", items: { type: "string", format: "binary" } }),
                options: z.string().optional().openapi({ description: "JSON: JobOptions" }),
              }),
            },
          },
        },
      },
      responses: { 202: json(Status, "Accepted"), ...problems },
    }),
    async (c) => {
      const body = await c.req.parseBody({ all: true });
      const raw = [body["files[]"], body.files].flat().filter((f): f is File => f instanceof File);
      if (!raw.length) return c.json({ error: { code: "BAD_REQUEST", message: "send one or more files as files[]" } }, 400);
      let parsed: z.infer<typeof JobOptionsBody>;
      try {
        const text = typeof body.options === "string" ? body.options : "{}";
        const r = JobOptionsBody.safeParse(JSON.parse(text));
        if (!r.success)
          return c.json(
            {
              error: {
                code: "BAD_REQUEST",
                message: `options: ${r.error.issues.map((i) => `${i.path.join(".") || "(root)"} ${i.message}`).join("; ")}`,
              },
            },
            400,
          );
        parsed = r.data;
      } catch {
        return c.json({ error: { code: "BAD_REQUEST", message: "options must be JSON" } }, 400);
      }
      const files = await Promise.all(raw.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
      const s = await manager.create(files, {
        today: parsed.today ?? today(),
        ...(parsed.currency ? { currency: parsed.currency.toUpperCase() } : {}),
        ...(parsed.objective ? { objective: parsed.objective } : {}),
        ...(parsed.web ? { web: true } : {}),
        ...(parsed.small_model ? { smallModel: true } : {}),
        ...(parsed.same_columns ? { sameColumns: parsed.same_columns } : {}),
        ...(parsed.numbers_only ? { numbersOnly: true } : {}),
        autoConfirm: parsed.auto_confirm ?? true,
      });
      return c.json(s, 202);
    },
  );

  app.openapi(
    createRoute({ method: "get", path: "/v1/jobs", summary: "List jobs", responses: { 200: json(z.array(Status), "Jobs") } }),
    async (c) => c.json(await manager.list(), 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/jobs/{id}",
      summary: "Job status, current stage, progress, timings and errors",
      request: { params: z.object({ id: JobId }) },
      responses: { 200: json(Status, "Status"), ...problems },
    }),
    async (c) => c.json(await manager.status(c.req.valid("param").id), 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/jobs/{id}/events",
      summary: "Server-Sent Events: stage_started, stage_completed, progress, awaiting_confirmation, warning, done, failed",
      request: { params: z.object({ id: JobId }) },
      responses: { 200: { description: "text/event-stream", content: { "text/event-stream": { schema: z.string() } } }, ...problems },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      await manager.status(id); // 404 before the stream starts
      return streamSSE(c, (stream) => relayEvents(manager, id, stream, o.onError));
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/jobs/{id}/metrics",
      summary:
        "The confirm screen: drafted metric definitions (YAML and plain words) with the column roles and their evidence, the table kinds and the business model",
      request: { params: z.object({ id: JobId }) },
      responses: {
        200: json(ConfirmView, "Metrics and roles"),
        ...problems,
      },
    }),
    async (c) => c.json(await manager.metrics(c.req.valid("param").id), 200),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/jobs/{id}/metrics",
      summary:
        "Confirm or edit the metric definitions and column roles (YAML body, optional `roles:` block); with metrics the job resumes, with roles only the drafts are redone and the job keeps waiting. A role outside the vocabulary or a column that does not exist is refused: UNKNOWN_ROLE, UNKNOWN_COLUMN",
      middleware: [bodyLimit({ maxSize: MAX_YAML })] as const,
      request: {
        params: z.object({ id: JobId }),
        body: { content: { "application/yaml": { schema: z.string() }, "text/plain": { schema: z.string() } } },
      },
      responses: { 202: json(Status, "Resumed, or still awaiting confirmation after a roles-only revision"), ...problems },
    }),
    async (c) => c.json(await manager.confirm(c.req.valid("param").id, await c.req.text()), 202),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/jobs/{id}/reopen",
      summary: "Ask a finished job's questions again: it waits at the confirm screen, and a new report takes the old one's place",
      request: { params: z.object({ id: JobId }) },
      responses: { 202: json(Status, "Queued; it will wait for confirmation"), ...problems },
    }),
    async (c) => c.json(await manager.reopen(c.req.valid("param").id), 202),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/jobs/{id}/report",
      summary: "report.json (Accept: application/json) or report.html (Accept: text/html, or ?format=html)",
      request: { params: z.object({ id: JobId }), query: z.object({ format: z.enum(["json", "html"]).optional() }) },
      responses: {
        200: {
          description: "The verified report",
          content: { "application/json": { schema: z.object({}).passthrough() }, "text/html": { schema: z.string() } },
        },
        ...problems,
      },
    }),
    async (c) => {
      const { id } = c.req.valid("param");
      const html =
        c.req.valid("query").format === "html" || (!c.req.valid("query").format && /text\/html/.test(c.req.header("accept") ?? ""));
      // The report holds untrusted text and an inline script, on the origin where the viewer keeps its token: sandbox it
      // (an opaque origin, no storage or cookies of ours) so one escaping slip can't become token theft (security §4).
      if (html)
        return c.html(await manager.reportHtml(id), 200, {
          "content-security-policy": "sandbox allow-scripts allow-modals",
          "x-content-type-options": "nosniff",
        });
      return c.json(await manager.report(id), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/jobs/{id}/ask",
      summary: "Ask a follow-up question; the answer is verified claims with facts and citations",
      middleware: [bodyLimit({ maxSize: MAX_QUESTION_BODY })] as const,
      request: {
        params: z.object({ id: JobId }),
        // Required: an optional body is validated only when the request says application/json.
        body: { required: true, content: { "application/json": { schema: z.object({ question: z.string().min(3).max(500) }) } } },
      },
      responses: {
        200: json(
          z.object({
            question: z.string(),
            claims: z.array(z.object({}).passthrough()),
            /** Each claim with its numbers filled in, in the same order. */
            texts: z.array(z.string()),
            facts: z.array(z.object({}).passthrough()),
            dropped: z.array(z.object({ claim: z.string(), reason: z.string() })),
            notCovered: z.string().optional(),
          }),
          "Answer",
        ),
        ...problems,
      },
    }),
    async (c) => c.json(JSON.parse(JSON.stringify(await manager.ask(c.req.valid("param").id, c.req.valid("json").question))), 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/jobs/{id}/facts/{factId}",
      summary: "Explain a number: SQL, parameters, definition and input rows",
      request: {
        params: z.object({
          id: JobId,
          factId: z
            .string()
            .regex(/^N\d+$/)
            .openapi({ param: { name: "factId", in: "path" } }),
        }),
      },
      responses: { 200: json(z.object({}).passthrough(), "Explanation"), ...problems },
    }),
    async (c) => {
      const p = c.req.valid("param");
      return c.json(JSON.parse(JSON.stringify(await manager.explain(p.id, p.factId))) as Record<string, unknown>, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/v1/jobs/{id}/resume",
      summary: "Continue a failed or interrupted job from its last completed stage",
      request: { params: z.object({ id: JobId }) },
      responses: { 202: json(Status, "Resumed, or still awaiting confirmation after a roles-only revision"), ...problems },
    }),
    async (c) => c.json(await manager.resume(c.req.valid("param").id), 202),
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/v1/jobs/{id}",
      summary: "Delete a job and its data",
      request: { params: z.object({ id: JobId }) },
      responses: { 204: { description: "Deleted" }, ...problems },
    }),
    async (c) => {
      await manager.delete(c.req.valid("param").id);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/about",
      summary: "Whether an AI model is connected, and the hosted providers that receive parts of the data",
      responses: { 200: json(z.object({ ai: z.boolean(), sends_to: z.array(z.string()) }), "About this server"), ...problems },
    }),
    async (c) => c.json({ ai: await manager.hasModel(), sends_to: [...(o.sendsTo ?? [])] }, 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/v1/health",
      summary: "Engine, DuckDB, model, search and Docling availability",
      responses: {
        200: json(
          z.object({
            ok: z.boolean(),
            version: z.string(),
            instance: z.string().optional(),
            checks: z.record(z.string(), z.object({ ok: z.boolean(), detail: z.string().optional() })),
          }),
          "Health",
        ),
      },
    }),
    async (c) => {
      // The provider, model and service details (and the model call behind them) are for the token holder: without
      // the token, health only says the engine is up.
      const checks: Record<string, { ok: boolean; detail?: string }> = {
        engine: { ok: true },
        duckdb: { ok: true, detail: "in-process (the jobs use it; not probed here)" },
        ...(o.health && authorized(c) ? await o.health() : {}),
      };
      return c.json(
        {
          ok: checks.engine?.ok === true && checks.duckdb?.ok === true,
          version: o.version ?? ENGINE_VERSION,
          ...(o.instance ? { instance: o.instance } : {}),
          checks,
        },
        200,
      );
    },
  );

  app.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: { title: "agentic-analytics", version: o.version ?? ENGINE_VERSION, description: "Files in, a verified and cited report out." },
    ...(o.token ? { security: [{ bearer: [] }] } : {}),
  });

  if (o.mcp) {
    const handler = o.mcp;
    app.all("/mcp", (c) => handler(c.req.raw));
  }

  // An API path that does not exist is an API error, never the viewer's page.
  const unknown = (c: Context) => c.json({ error: { code: "NOT_FOUND", message: `no API path ${c.req.method} ${c.req.path}` } }, 404);
  app.all("/v1", unknown);
  app.all("/v1/*", unknown);

  // The viewer: static files from its build, with index.html for client-side routes.
  app.get("*", (c) => {
    // Its buttons delete and start jobs, so no other page may show it in a frame and borrow a click.
    c.header("content-security-policy", "frame-ancestors 'none'");
    c.header("x-frame-options", "DENY");
    const read = o.viewerFiles ? (name: string) => o.viewerFiles?.get(name) : o.viewerDir ? fromDir(o.viewerDir) : undefined;
    if (!read)
      return c.html(
        '<!doctype html><title>agentic-analytics</title><p>The API is running. This build has no viewer: a job\'s report is at <code>/v1/jobs/{id}/report?format=html</code>. API spec: <a href="/openapi.json">/openapi.json</a>.</p>',
        200,
      );
    const page = read("index.html");
    if (!page)
      return c.html(
        '<!doctype html><title>agentic-analytics</title><p>The API is running. The viewer is not built: run <code>bun run --filter @agentic-analytics/viewer build</code>. API spec: <a href="/openapi.json">/openapi.json</a>.</p>',
        200,
      );
    let path: string;
    try {
      path = decodeURIComponent(new URL(c.req.url).pathname);
    } catch {
      return c.json({ error: { code: "BAD_REQUEST", message: "malformed path" } }, 400);
    }
    const name = normalize(path.replaceAll("\\", "/")).replaceAll("\\", "/").replace(/^\/+/, "");
    const file = name && !name.startsWith("..") ? read(name) : undefined;
    return c.body(new Uint8Array(file ?? page), 200, {
      "content-type": file ? (TYPES[extname(name)] ?? "application/octet-stream") : "text/html; charset=UTF-8",
    });
  });
  return app;
}
