// @vitest-environment happy-dom
// Skipped stages, resume and delete, the ask box, drag and drop, and a view that starts over between rounds.
import type { JobEvent } from "@agentic-analytics/schema";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api.ts";
import { type Api, initialView, reduce } from "../src/index.ts";
import { JobPage } from "../src/job-page.tsx";
import { UploadPage } from "../src/upload-page.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const base = { job_id: "j", at: "2026-07-01T00:00:00.000Z" };
const event = (seq: number, rest: object) => ({ ...base, seq, ...rest }) as JobEvent;
const fakeApi = (over: Partial<Api>): Api => ({
  about: async () => ({ ai: true, sends_to: [] }),
  createJob: async () => "j",
  follow: async () => {},
  metrics: () => new Promise(() => {}),
  confirm: async () => {},
  reopen: async () => {},
  reportHtml: async () => "<!doctype html><p>report</p>",
  jobs: async () => [],
  status: async () => ({ job_id: "j", status: "done", updated_at: base.at }),
  resume: async () => {},
  remove: async () => {},
  ask: async () => ({ texts: ["Revenue fell 12%"], dropped: [] }),
  ...over,
});

let root: Root | undefined;
let host: HTMLElement | undefined;
function cleanup() {
  const r = root;
  root = undefined;
  if (r) act(() => r.unmount());
  host?.remove();
}
afterEach(cleanup);
async function render(el: ReturnType<typeof createElement>): Promise<HTMLElement> {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(el));
  return host;
}
const button = (page: HTMLElement, name: string) => [...page.querySelectorAll("button")].find((b) => b.textContent === name);
const click = (page: HTMLElement, name: string) => act(async () => button(page, name)?.click());

describe("the job view", () => {
  it("marks a stage the run passed by as skipped", () => {
    let v = reduce(initialView(), event(0, { type: "stage_completed", stage: "METRICS_DRAFT", duration_ms: 1 }));
    v = reduce(v, event(1, { type: "stage_started", stage: "MEASURE" }));
    expect(v.stages.AWAIT_CONFIRM).toBe("skipped");
    expect(v.stages.DETECT).toBe("pending");
    v = reduce(v, event(2, { type: "done" }));
    expect(v.stages.WEB_CONTEXT).toBe("skipped");
  });

  it("after a resume, the replayed failure is history, and warnings are not doubled", () => {
    const history = [
      event(0, { type: "warning", stage: "PROFILE", code: "W", message: "web off" }),
      event(1, { type: "failed", stage: "EXPLAIN", error: { code: "PROVIDER", message: "no model" } }),
    ];
    let v = history.reduce(reduce, initialView());
    v = reduce(v, { type: "continued" });
    v = history.reduce(reduce, v);
    expect(v.phase).toBe("running");
    expect(v.warnings).toEqual(["web off"]);
    v = reduce(v, event(2, { type: "failed", stage: "EXPLAIN", error: { code: "PROVIDER", message: "again" } }));
    expect(v.phase).toBe("failed");
  });

  it("the status reply's own failure event (seq -1) doesn't bring the old failure back after a resume", () => {
    const error = { code: "PROVIDER", message: "no model" };
    const history = [event(0, { type: "stage_started", stage: "EXPLAIN" }), event(1, { type: "failed", stage: "EXPLAIN", error })];
    let v = history.reduce(reduce, initialView());
    v = reduce(v, event(-1, { type: "failed", error }));
    v = reduce(v, { type: "continued" });
    v = history.reduce(reduce, v);
    expect(v.phase).toBe("running");
  });

  it("an interrupted job's history is behind a resume too, though no failure was logged in it", () => {
    let v = reduce(initialView(), event(0, { type: "stage_started", stage: "EXPLAIN" }));
    v = reduce(v, event(-1, { type: "failed", error: { code: "INTERRUPTED", message: "stopped" } }));
    expect(v.phase).toBe("failed");
    v = reduce(v, { type: "continued" });
    expect(v.after).toBe(0);
  });
});

describe("JobPage actions", () => {
  it("a resumed job that is queued behind another shows as waiting, with no Resume button", async () => {
    let resumed = false;
    const log = [
      event(0, { type: "stage_completed", stage: "PROFILE", duration_ms: 1 }),
      event(1, { type: "stage_started", stage: "EXPLAIN" }),
      event(2, { type: "failed", stage: "EXPLAIN", error: { code: "PROVIDER", message: "no model" } }),
    ];
    const api = fakeApi({
      // A queued job's stream replays its history and stays open.
      follow: async (_, on) => {
        for (const e of log) on(e);
        if (resumed) await new Promise(() => {});
      },
      status: async () => ({ job_id: "j", status: resumed ? "queued" : "failed", updated_at: base.at }),
      resume: async () => {
        resumed = true;
      },
    });
    const page = await render(createElement(JobPage, { api, jobId: "j" }));
    await click(page, "Try again");
    await vi.waitFor(() => expect(page.querySelector('[role="status"]')?.textContent).toContain("Waiting its turn"));
    expect(button(page, "Try again")).toBeUndefined();
    expect(page.textContent).not.toContain("PROVIDER: no model");
    expect(page.querySelector(".stage.done")?.textContent).toContain("done");
    expect(page.querySelector(".stage.running")).toBeNull();
    expect(page.querySelector(".stage.failed")).toBeNull();
  });

  it("an interrupted job can be resumed, then deleted", async () => {
    const resume = vi.fn(async () => {});
    const remove = vi.fn(async () => {});
    const status = async () => ({
      job_id: "j",
      status: "failed",
      updated_at: base.at,
      error: { code: "INTERRUPTED", message: "the engine stopped while this job ran" },
    });
    const page = await render(createElement(JobPage, { api: fakeApi({ status, resume, remove }), jobId: "j" }));
    await vi.waitFor(() => expect(page.textContent).toContain("the engine stopped while this job ran"));
    await click(page, "Try again");
    expect(resume).toHaveBeenCalledWith("j");
    await vi.waitFor(() => expect(button(page, "Delete this report")).toBeDefined());
    await click(page, "Delete this report");
    expect(remove).not.toHaveBeenCalled();
    await click(page, "Delete for good");
    expect(remove).toHaveBeenCalledWith("j");
    expect(location.hash).toBe("#/");
  });

  it("is headed by its files, or by its id when they are not known", async () => {
    const jobs = async () => [{ job_id: "j", status: "done" as const, updated_at: base.at, files: ["sales.csv", "costs.xlsx"] }];
    const named = await render(createElement(JobPage, { api: fakeApi({ jobs: jobs as Api["jobs"] }), jobId: "j" }));
    await vi.waitFor(() => expect(named.querySelector("h1")?.textContent).toBe("sales.csv, costs.xlsx"));
    act(() => root?.unmount());
    expect((await render(createElement(JobPage, { api: fakeApi({}), jobId: "j" }))).querySelector("h1")?.textContent).toBe("Job j");
  });

  it("a finished job offers the report to open and download, and answers questions", async () => {
    const ask = vi.fn(async () => ({ texts: ["Revenue fell 12%"], dropped: [{}] }));
    const api = fakeApi({ follow: async (_id, on) => on(event(0, { type: "done" })), ask });
    const page = await render(createElement(JobPage, { api, jobId: "j" }));
    await vi.waitFor(() => expect(page.querySelector("iframe.report")).not.toBeNull());
    expect(page.querySelector('[role="status"]')?.textContent).toBe("Done. The report is below.");
    expect(page.querySelector("a[download]")?.getAttribute("download")).toBe("Sales report.html");
    expect(button(page, "Open in a new tab")).toBeDefined();
    const input = page.querySelector("#question") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "why?");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => page.querySelector("form.ask")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(ask).toHaveBeenCalledWith("j", "why?");
    expect(page.textContent).toContain("Revenue fell 12%");
    expect(page.textContent).toContain("1 of its sentences did not pass the checks");
    ask.mockResolvedValue({ texts: [], dropped: [{}] });
    await act(async () => page.querySelector("form.ask")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(page.textContent).toContain("did not pass our checks, so it is not shown");
    expect(page.textContent).not.toContain("does not answer this question");
  });
});

describe("without an AI model", () => {
  const drop = (page: HTMLElement) => {
    const e = new Event("drop", { bubbles: true, cancelable: true });
    Object.assign(e, { dataTransfer: { files: [new File(["date,amount"], "sales.csv")] } });
    return act(async () => page.querySelector(".drop")?.dispatchEvent(e));
  };

  it("the upload page says so in plain words and goes on with the same files, on a click", async () => {
    const createJob = vi.fn(async (_files: readonly File[], options: Record<string, unknown>) => {
      if (!options.numbers_only) throw new ApiError(503, "NO_MODEL", "put GROQ_API_KEY in .env");
      return "j2";
    });
    const page = await render(createElement(UploadPage, { api: fakeApi({ createJob }) }));
    await drop(page);
    await click(page, "Make my report");
    expect(page.textContent).toContain("The AI model did not answer");
    expect(page.textContent).not.toContain("GROQ_API_KEY");
    expect(createJob).toHaveBeenCalledTimes(1);
    await click(page, "Make the report without AI");
    expect(createJob.mock.calls[1]?.[0].map((f) => f.name)).toEqual(["sales.csv"]);
    expect(createJob.mock.calls[1]?.[1]).toMatchObject({ numbers_only: true });
    expect(location.hash).toBe("#/jobs/j2");
  });

  it("a step that broke inside the program is not read out in the program's words", async () => {
    const status = async () => ({
      job_id: "j",
      status: "failed" as const,
      updated_at: "2026-12-31T00:00:00Z",
      error: { code: "INVALID_DRAFT", message: "DECIDE failed: concentration[0] unknown fact N311" },
    });
    const page = await render(createElement(JobPage, { api: fakeApi({ status }), jobId: "j" }));
    await vi.waitFor(() => expect(page.querySelector('[role="alert"]')?.textContent).toContain("Your files are fine"));
    expect(page.querySelector('[role="alert"]')?.textContent).not.toContain("N311");
    expect(page.querySelector("details")?.textContent).toContain("N311");
  });

  it("a page that knows there is no model says what is missing first, and one press makes the report", async () => {
    const createJob = vi.fn(async (_files: readonly File[], _options: Record<string, unknown>) => "j4");
    const page = await render(createElement(UploadPage, { api: fakeApi({ createJob, about: async () => ({ ai: false, sends_to: [] }) }) }));
    expect(page.textContent).toContain("no written reasons or advice: no AI model is connected");
    // What only a model can use is not asked for.
    expect(page.querySelector('input[type="checkbox"]')).toBeNull();
    await click(page, "Try a sample");
    expect(createJob.mock.calls[0]?.[1]).toMatchObject({ numbers_only: true, web: false });
    expect(location.hash).toBe("#/jobs/j4");
  });

  it("a sample refused for want of a model goes on as the sample", async () => {
    const createJob = vi.fn(async (_files: readonly File[], options: Record<string, unknown>) => {
      if (!options.numbers_only) throw new ApiError(503, "NO_MODEL", "no key");
      return "j3";
    });
    const page = await render(createElement(UploadPage, { api: fakeApi({ createJob }) }));
    await click(page, "Try a sample");
    await click(page, "Make the report without AI");
    const [file] = createJob.mock.calls[1]?.[0] ?? [];
    expect(file?.name).toBe("sample-sales.csv");
    expect(await file?.text()).toMatch(/^date,customer,product,quantity,amount\n2025-01-04,Lotus Shop,Batteries,/);
  });

  it("its report takes no questions, so no question box is shown", async () => {
    const follow: Api["follow"] = async (_id, on) => on(event(0, { type: "done", report_path: "r" }));
    const status = async () => ({ job_id: "j", status: "done", updated_at: base.at, numbers_only: true });
    const page = await render(createElement(JobPage, { api: fakeApi({ follow, status }), jobId: "j" }));
    expect(page.querySelector("iframe.report")).not.toBeNull();
    expect(page.querySelector("#question")).toBeNull();
  });
});

describe("UploadPage", () => {
  it("says where the data goes from the server's settings, and nothing when they are unknown", async () => {
    const said = async (about: Api["about"]) => {
      const page = await render(createElement(UploadPage, { api: fakeApi({ about }) }));
      const text = page.textContent ?? "";
      cleanup();
      return text;
    };
    expect(await said(async () => ({ ai: true, sends_to: [] }))).toContain("Your files stay on");
    const hosted = await said(async () => ({ ai: true, sends_to: ["api.groq.com"] }));
    expect(hosted).toContain("To write the text, names and amounts from them, and parts of any document you add, go to api.groq.com.");
    expect(await said(() => Promise.reject(new Error("down")))).not.toContain("Your files stay on");
  });

  it("takes dropped files and creates one job however often Start is pressed", async () => {
    let calls = 0;
    const createJob = () => {
      calls++;
      return new Promise<string>(() => {});
    };
    const page = await render(createElement(UploadPage, { api: fakeApi({ createJob }) }));
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { files: [new File(["a"], "sales.csv")] } });
    await act(async () => page.querySelector(".drop")?.dispatchEvent(drop));
    expect(drop.defaultPrevented).toBe(true);
    expect(page.textContent).toContain("sales.csv 1 KB");
    const submit = () => page.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await act(async () => submit());
    await act(async () => submit());
    expect(calls).toBe(1);
    expect(button(page, "Uploading…")?.disabled).toBe(true);
  });
});

describe("changing what was counted", () => {
  it("is asked before anything happens, and the earlier report stays within reach while the questions wait", async () => {
    let again = false;
    const reopen = vi.fn(async () => {
      again = true;
    });
    const api = fakeApi({ reopen, follow: async (_, on) => on(event(again ? 1 : 0, { type: again ? "awaiting_confirmation" : "done" })) });
    const page = await render(createElement(JobPage, { api, jobId: "j" }));
    await vi.waitFor(() => expect(button(page, "Change what was counted")).toBeDefined());
    await click(page, "Change what was counted");
    expect(reopen).not.toHaveBeenCalled();
    await click(page, "Keep this report");
    await click(page, "Change what was counted");
    await click(page, "Ask me again");
    expect(reopen).toHaveBeenCalledWith("j");
    await vi.waitFor(() => expect(page.textContent).toContain("Your earlier report is still here"));
    expect(page.querySelector("a[download]")).not.toBeNull();
  });

  it("a first run has no earlier report, and says nothing about one", async () => {
    const api = fakeApi({
      follow: async (_, on) => on(event(0, { type: "awaiting_confirmation" })),
      reportHtml: () => Promise.reject(new ApiError(409, "NOT_READY", "job j has no report yet")),
    });
    const page = await render(createElement(JobPage, { api, jobId: "j" }));
    await vi.waitFor(() => expect(button(page, "Delete this report")).toBeDefined());
    expect(page.textContent).not.toContain("earlier report");
    expect(page.querySelector(".error")).toBeNull();
  });
});
