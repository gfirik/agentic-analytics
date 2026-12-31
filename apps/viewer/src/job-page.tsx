// One job: its progress, the questions it asks, and its report.
import type { JobEvent } from "@agentic-analytics/schema";
import { STAGE_NAMES } from "@agentic-analytics/schema/stages";
import { useCallback, useEffect, useReducer, useState } from "react";
import { type Api, ApiError } from "./api.ts";
import { CheckForm } from "./check-form.tsx";
import { Failure } from "./failure.tsx";
import { AskBox, JobActions, ReportLinks } from "./job-actions.tsx";
import { MetricsForm } from "./metrics-form.tsx";
import { filesName, reportName } from "./names.ts";
import { initialView, type JobView, queuedView, reduce, STAGES, type StageState } from "./state.ts";

const STATE_WORDS: Record<StageState, string> = {
  pending: "to do",
  running: "running",
  done: "done",
  waiting: "needs you",
  failed: "failed",
  skipped: "skipped",
};

export function Pipeline({ view }: { view: JobView }) {
  return (
    <ol className="pipeline">
      {STAGES.map((s) => (
        <li key={s} className={`stage ${view.stages[s]}`} aria-current={view.stages[s] === "running" ? "step" : undefined}>
          {STAGE_NAMES[s]} <span className="state">{STATE_WORDS[view.stages[s]]}</span>
        </li>
      ))}
    </ol>
  );
}

/** One sentence for where the job stands, announced to screen readers as it changes. */
function standing(view: JobView, queued: boolean): string {
  if (queued) return "Waiting its turn: another report is being made first.";
  if (view.phase === "done") return "Done. The report is below.";
  if (view.phase === "failed") return "The report could not be finished.";
  if (view.phase === "awaiting_confirmation") return "Waiting for your answers.";
  const running = STAGES.find((s) => view.stages[s] === "running");
  if (!running) return "Starting…";
  return `${STAGE_NAMES[running]}…${view.message ? ` ${view.message}` : ""}`;
}

/** How often a waiting job's status is asked: its stream says nothing until it starts. */
const QUEUE_POLL_MS = 2000;

export function JobPage({ api, jobId }: { api: Api; jobId: string }) {
  const [events, dispatch] = useReducer(reduce, undefined, initialView);
  const [queued, setQueued] = useState(false);
  const [canAsk, setCanAsk] = useState(false);
  const [files, setFiles] = useState<readonly string[]>([]);
  const view = queued ? queuedView(events) : events;
  const [html, setHtml] = useState<string>();
  const [round, setRound] = useState(0);
  // A stream or report that fails is shown, not swallowed: a frozen all-pending pipeline says nothing.
  const [failure, setFailure] = useState<unknown>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` re-opens the event stream after a confirmation or resume
  useEffect(() => {
    const ctl = new AbortController();
    setFailure(undefined);
    let ended = false;
    api
      .follow(
        jobId,
        (e: JobEvent) => {
          if (e.type === "done" || e.type === "failed" || e.type === "awaiting_confirmation") ended = true;
          dispatch(e);
        },
        ctl.signal,
      )
      .then(
        // A stream that closes before the job reaches a stopping point would leave the page "running" forever: an
        // interrupted job (the engine restarted) says so in its status.
        async () => {
          if (ctl.signal.aborted) return;
          const status = await api.status(jobId);
          if (status.status === "failed" && status.error)
            dispatch({
              type: "failed",
              job_id: jobId,
              // Not from the job's history (nothing was logged), so a replay rule never hides it.
              seq: -1,
              at: status.updated_at,
              error: status.error,
            });
          else if (!ended) setFailure(new Error("The event stream ended before the job finished. Reload to follow it again."));
        },
        (err: unknown) => {
          if (!ctl.signal.aborted) setFailure(err);
        },
      )
      .catch(setFailure);
    return () => ctl.abort();
  }, [api, jobId, round]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` asks again after a confirmation or resume
  useEffect(() => {
    let left = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      const now = await api.status(jobId);
      const waiting = now.status === "queued";
      if (left) return;
      setCanAsk(!now.numbers_only);
      setQueued(waiting);
      if (waiting) timer = setTimeout(() => ask().catch(setFailure), QUEUE_POLL_MS);
    };
    ask().catch(setFailure);
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [api, jobId, round]);
  useEffect(() => {
    // Only the heading's name: without it the page shows the job id.
    api.jobs().then(
      (jobs) => setFiles(jobs.find((j) => j.job_id === jobId)?.files ?? []),
      () => setFiles([]),
    );
  }, [api, jobId]);
  useEffect(() => {
    if (view.phase === "done") api.reportHtml(jobId).then(setHtml, setFailure);
    // Asked again from a finished report: that report stays within reach until the new one is made. A first run has none.
    else if (view.phase === "awaiting_confirmation")
      api.reportHtml(jobId).then(setHtml, (err: unknown) => {
        if (!(err instanceof ApiError && err.code === "NOT_READY")) setFailure(err);
      });
  }, [api, jobId, view.phase]);
  /** The job runs on: the view starts again from the events, which the new stream replays. */
  const again = useCallback(() => {
    dispatch({ type: "continued" });
    // What was read so far may be the report before this one.
    setHtml(undefined);
    setRound((r) => r + 1);
  }, []);
  const { phase } = view;
  const making = phase === "running" || phase === "failed";
  // The state's code is for a bug report; the sentence is for the person.
  const [, code, said] = /^([A-Z_]+): ([\s\S]*)$/.exec(view.error ?? "") ?? [undefined, undefined, view.error];
  const plain = said?.replace(/^[A-Z_]+ failed: /, "");
  // These say what broke inside the program; every other message was written for the person who uploaded the files.
  const inside = /^(STAGE_FAILED|INVALID_|UNKNOWN_|UNVERIFIABLE|CALC_|NO_VALUE|MISSING_PROMPT|EXTERNAL_FACT)/.test(code ?? "");
  const past = STAGES.filter((s) => view.stages[s] === "done" || view.stages[s] === "skipped").length;
  return (
    <section className={phase === "done" ? "job finished" : making ? "job making" : "job"}>
      <div className={making ? "field" : undefined}>
        <div className="job-head">
          {phase === "done" ? <a href="#/">All reports</a> : null}
          <h1>{files.length ? filesName(files) : `Job ${jobId}`}</h1>
          {phase === "done" && html ? <ReportLinks html={html} name={reportName(html)} /> : null}
          {phase === "done" || phase === "awaiting_confirmation" ? (
            <JobActions api={api} jobId={jobId} done={phase === "done"} failed={false} onResumed={again} />
          ) : null}
        </div>
        {phase === "running" ? <progress max={STAGES.length} value={past} aria-label="Progress" /> : null}
        <p className={making ? "standing" : "unseen"} role="status">
          {standing(view, queued)}
        </p>
        {view.warnings.map((w) => (
          <p key={w} className="warning">
            {w}
          </p>
        ))}
        {phase === "failed" ? (
          <p className="error" role="alert">
            {inside
              ? "Something went wrong inside the program. Your files are fine and still here. Press Try again; if it stops again, send us the details below."
              : plain}
          </p>
        ) : null}
        {failure ? <Failure error={failure} /> : null}
        {phase === "failed" ? <JobActions api={api} jobId={jobId} failed onResumed={again} /> : null}
        {making ? (
          <details>
            <summary>{phase === "failed" ? "Details" : "All steps"}</summary>
            <Pipeline view={view} />
            {code ? (
              <p className="muted">
                {code}
                {inside ? `: ${said}` : ""}
              </p>
            ) : null}
          </details>
        ) : null}
      </div>
      {phase === "awaiting_confirmation" && html ? (
        <div className="actions earlier-report">
          <span>Your earlier report is still here until the new one is ready.</span>
          <ReportLinks html={html} name={reportName(html)} />
        </div>
      ) : null}
      {phase === "awaiting_confirmation" ? (
        <CheckForm api={api} jobId={jobId} onConfirmed={again} advanced={<MetricsForm api={api} jobId={jobId} onConfirmed={again} />} />
      ) : null}
      {phase === "done" && html ? (
        <>
          {canAsk ? <AskBox api={api} jobId={jobId} /> : null}
          <iframe title="report" className="report" srcDoc={html} sandbox="allow-scripts allow-modals" />
        </>
      ) : null}
    </section>
  );
}
