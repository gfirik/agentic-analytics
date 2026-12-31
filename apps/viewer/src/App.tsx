// The viewer (interfaces §5): upload → live progress (stages light up as they run) → metric confirmation →
// the embedded report with follow-up questions. Hash routes keep it a static bundle that `aa serve` can host at `/`.
import type { ConfirmView, JobEvent } from "@agentic-analytics/schema";
import { ago, STAGE_NAMES, STATUS_WORDS } from "@agentic-analytics/schema/stages";
import { type FormEvent, useCallback, useEffect, useMemo, useReducer, useState } from "react";
import { type About, type Api, ApiError, createApi, errorText, type JobSummary } from "./api.ts";
import { CheckForm } from "./check-form.tsx";
import { AskBox, JobActions, ReportLinks } from "./job-actions.tsx";
import { sampleFile } from "./sample.ts";
import { initialView, type JobView, queuedView, reduce, STAGES, type StageState } from "./state.ts";

function useRoute(): string {
  const [hash, setHash] = useState(() => (typeof location === "undefined" ? "" : location.hash));
  useEffect(() => {
    const on = () => setHash(location.hash);
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return hash;
}

function tokenFromStorage(): string | undefined {
  try {
    return localStorage.getItem("aa-token") ?? undefined;
  } catch {
    return undefined;
  }
}

/** Asks for the API token after a 401 and keeps it in this browser (`aa-token`), then reloads with it. */
export function TokenForm() {
  const [token, setToken] = useState("");
  const [blocked, setBlocked] = useState(false);
  const save = (e: FormEvent) => {
    e.preventDefault();
    try {
      localStorage.setItem("aa-token", token.trim());
    } catch {
      // Storage is blocked (a private window): the token can't be kept, so say so instead of reloading in a loop.
      setBlocked(true);
      return;
    }
    location.reload();
  };
  return (
    <form onSubmit={save} className="token">
      <label>
        Access token
        <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" />
      </label>
      <button type="submit" disabled={!token.trim()}>
        Save and reload
      </button>
      {blocked ? <p className="error">This browser won't store the token; allow site data for this page.</p> : null}
    </form>
  );
}

/** A failed call, said in the page; a 401 also offers the token field. */
export function Failure({ error }: { error: unknown }) {
  return (
    <>
      <p className="error">{errorText(error)}</p>
      {error instanceof ApiError && error.status === 401 ? <TokenForm /> : null}
    </>
  );
}

export function App() {
  const route = useRoute();
  const api = useMemo(() => createApi("", tokenFromStorage()), []);
  const job = /^#\/jobs\/([\w-]+)/.exec(route)?.[1];
  return (
    <main>
      <header>
        <a href="#/">agentic-analytics</a>
      </header>
      {job ? <JobPage key={job} api={api} jobId={job} /> : <UploadPage api={api} />}
    </main>
  );
}

/** Where the files and what is in them go, from the server's own settings. */
function whereDataGoes(about: About, web: boolean): string {
  const here = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) ? "this computer" : "the computer that runs this page";
  const files = `Your files stay on ${here}.`;
  if (!about.ai) return `${files} The report has every number checked, but no written reasons or advice: no AI model is connected.`;
  if (about.sends_to.length)
    return `${files} To write the text, names and amounts from them, and parts of any document you add, go to ${about.sends_to.join(" and ")}.`;
  return web ? `${files} Only search words go to the web.` : files;
}

export function UploadPage({ api }: { api: Api }) {
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const [objective, setObjective] = useState("");
  const [about, setAbout] = useState<About>();
  const [web, setWeb] = useState(false);
  const [error, setError] = useState<string>();
  /** The engine has no model to work with: the person may go on without one, never silently. */
  const [tried, setTried] = useState<readonly File[]>();
  const [busy, setBusy] = useState(false);
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  const [listError, setListError] = useState<unknown>();
  useEffect(() => {
    api.jobs().then(setJobs, setListError);
    // Without an answer the page says nothing about where data goes, sooner than something wrong.
    api.about().then(setAbout, () => {});
  }, [api]);
  const start = async (numbersOnly: boolean, chosen: readonly File[] = files) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setTried(undefined);
    try {
      const id = await api.createJob(chosen, {
        auto_confirm: "when_plain",
        web: web && !numbersOnly,
        ...(objective ? { objective } : {}),
        ...(numbersOnly ? { numbers_only: true } : {}),
      });
      location.hash = `#/jobs/${id}`;
    } catch (err) {
      if (err instanceof ApiError && err.code === "NO_MODEL") setTried(chosen);
      else setError(errorText(err));
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    return start(about?.ai === false);
  };
  const noAi = about?.ai === false;
  return (
    <section className="upload">
      <div className="field">
        <h1>See what changed in your sales{noAi ? "" : ", and why"}</h1>
        <form onSubmit={submit}>
          <label
            className={over ? "drop over" : "drop"}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={(e) => {
              // Moving onto a child also fires this: only leaving the box itself counts.
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              const dropped = [...e.dataTransfer.files];
              if (dropped.length) setFiles((had) => together(had, dropped));
            }}
          >
            <strong className="ask-file">{files.length ? "Drop more files here" : "Drop your sales files here"}</strong>
            <span className="button">{files.length ? "Add more files" : "Choose files"}</span>
            <span className="muted">Excel, CSV or a sales report from 1C{noAi ? "." : ". PDF, Word and email files can add reasons."}</span>
            <input
              className="unseen"
              type="file"
              multiple
              onChange={(e) => {
                // Closing the file window without a choice keeps the files chosen before.
                const more = [...(e.target.files ?? [])];
                if (more.length) setFiles((had) => together(had, more));
                // So the same file can be picked again after it was taken off the list.
                e.target.value = "";
              }}
            />
          </label>
          {files.length ? (
            <ul className="chosen" aria-label="Chosen files">
              {files.map((f) => (
                <li key={f.name}>
                  <span>
                    {f.name} <span className="muted">{size(f.size)}</span>
                  </span>
                  <button
                    type="button"
                    className="off"
                    aria-label={`Take ${f.name} off`}
                    onClick={() => setFiles(files.filter((x) => x !== f))}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {noAi ? null : (
            <>
              <label>
                What do you want to know? (optional)
                <input
                  value={objective}
                  onChange={(e) => setObjective(e.target.value)}
                  placeholder="Why did sales fall this autumn?"
                  maxLength={500}
                />
              </label>
              <label className="check">
                <input type="checkbox" checked={web} onChange={(e) => setWeb(e.target.checked)} /> Also search the web for outside reasons
              </label>
            </>
          )}
          <div className="actions">
            <button type="submit" disabled={!files.length || busy} aria-busy={busy}>
              {busy ? "Uploading…" : "Make my report"}
            </button>
            <button type="button" className="quiet" disabled={busy} onClick={() => start(noAi, [sampleFile()])}>
              Try a sample
            </button>
          </div>
          {about ? <p className="muted">{whereDataGoes(about, web && !noAi)}</p> : null}
          {tried ? (
            <div className="notice" role="alert">
              <p>
                <strong>The AI model did not answer.</strong> You can still have the report now: what changed, by how much and who moved it,
                with charts and every number checked. It will have no written reasons or advice, and it won't read PDF, Word or email files.
              </p>
              <button type="button" onClick={() => start(true, tried)}>
                Make the report without AI
              </button>
            </div>
          ) : null}
          {error ? (
            <p className="error" role="alert">
              {error}
            </p>
          ) : null}
        </form>
      </div>
      <div className="earlier">
        {listError ? <Failure error={listError} /> : null}
        {jobs.length ? (
          <>
            <h2>Earlier reports</h2>
            <ul className="jobs">
              {jobs.map((j) => (
                <li key={j.job_id}>
                  <a href={`#/jobs/${j.job_id}`}>{j.headline ?? (j.files?.length ? filesName(j.files) : j.job_id)}</a>
                  <span className="muted">
                    {j.headline && j.files?.length ? `${filesName(j.files)} · ` : ""}
                    {j.status === "done" ? "" : `${(STATUS_WORDS as Record<string, string>)[j.status] ?? j.status} · `}
                    {j.created_at ? ago(j.created_at, Date.now()) : ""}
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </section>
  );
}

/** What a downloaded report is called: its own title, "What changed in your business · Jan–Dec 2026". */
export const reportName = (html: string): string =>
  (/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? "Sales report")
    .replaceAll("&amp;", "&")
    .replace(/ · /g, ", ")
    .replace(/[\\/:*?"<>|&]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The files of a report as one short name: "sales-2026-01.xlsx and 11 more files". */
const filesName = (files: readonly string[]) => (files.length > 2 ? `${files[0]} and ${files.length - 1} more files` : files.join(", "));

/** Files picked in turns add up; the same file picked again takes its place. */
export const together = (had: readonly File[], more: readonly File[]) => [
  ...had.filter((f) => !more.some((m) => m.name === f.name)),
  ...more,
];

/** "340 KB", "2.1 MB": enough to tell files apart. */
const size = (bytes: number) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(1)} MB`);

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
  }, [api, jobId, view.phase]);
  /** The job runs on: the view starts again from the events, which the new stream replays. */
  const again = useCallback(() => {
    dispatch({ type: "continued" });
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
        <p className={phase === "running" || phase === "failed" ? "standing" : "unseen"} role="status">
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
        {phase === "running" || phase === "failed" ? (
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

type RoleRow = ConfirmView["roles"][number];

/** A roles block as flow-style YAML (JSON is valid YAML), so the screen can append it to the metrics text. */
const rolesBlock = (roles: readonly { table: string; column: string; role: string }[], model: string): string =>
  `roles: ${JSON.stringify(roles.map((r) => ({ table: r.table, column: r.column, role: r.role })))}\nbusiness_model: ${JSON.stringify({ model })}\n`;

/**
 * The confirm screen (interfaces §5, semantics §5): the column roles with their evidence, the table kinds and the business
 * model, and the drafted metrics, on one form. Changing a role and pressing "Update the drafts" has the engine draft the
 * metrics again from the new roles; "Confirm and continue" confirms everything shown and resumes the job.
 */
export function MetricsForm({ api, jobId, onConfirmed }: { api: Api; jobId: string; onConfirmed: () => void }) {
  const [data, setData] = useState<ConfirmView>();
  const [yaml, setYaml] = useState("");
  const [roles, setRoles] = useState<Record<string, string>>({});
  const [model, setModel] = useState("");
  const [error, setError] = useState<string>();
  const [loadError, setLoadError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const show = useCallback((m: ConfirmView) => {
    setData(m);
    setYaml(m.metrics_yaml ?? m.yaml);
    setRoles(Object.fromEntries(m.roles.map((r) => [`${r.table}/${r.column}`, r.role])));
    setModel(m.business_model?.model ?? "unknown");
  }, []);
  useEffect(() => {
    api.metrics(jobId).then(show, setLoadError);
  }, [api, jobId, show]);
  const rows: RoleRow[] = data?.roles ?? [];
  const posted = rows.map((r) => ({ table: r.table, column: r.column, role: roles[`${r.table}/${r.column}`] ?? r.role }));
  const dirty = data !== undefined && (posted.some((r, i) => r.role !== rows[i]?.role) || model !== data.business_model?.model);
  const update = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await api.confirm(jobId, `version: 1\n${rolesBlock(posted, model)}`);
      show(await api.metrics(jobId));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.confirm(jobId, `${yaml.trimEnd()}\n${rolesBlock(posted, model)}`);
      // Stays busy: the page moves on and takes this form away.
      onConfirmed();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  if (loadError) return <Failure error={loadError} />;
  if (!data) return <p className="muted">Loading the drafted metrics…</p>;
  return (
    <form onSubmit={confirm} className="metrics">
      <h2>Confirm the column roles and metric definitions</h2>
      <p className="muted">
        Roles say what each column means, and they decide which analyses run. Every number in the report is computed from the metrics below.
        Change a role, then update the drafts to see the metrics it produces.
      </p>
      <h3>Column roles</h3>
      {rows.length ? (
        <div className="scroll">
          <table className="roles">
            <thead>
              <tr>
                <th>Column</th>
                <th>Role</th>
                <th>Status</th>
                <th>Evidence</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const key = `${r.table}/${r.column}`;
                return (
                  <tr key={key}>
                    <td>
                      {r.table}.{r.label}
                    </td>
                    <td>
                      <select
                        aria-label={`Role of ${r.table}.${r.label}`}
                        value={roles[key] ?? r.role}
                        onChange={(e) => setRoles({ ...roles, [key]: e.target.value })}
                      >
                        {data.vocabulary.map((v) => (
                          <option key={v} value={v}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>{r.status}</td>
                    <td>{r.evidence.join("; ")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">No column has a role.</p>
      )}
      <h3>Table kinds</h3>
      <ul>
        {data.table_kinds.map((k) => (
          <li key={k.table_id}>
            {k.table}: {k.kind}
            {k.evidence.length ? ` (from ${k.evidence.join(", ")})` : ""}
          </li>
        ))}
      </ul>
      <label>
        Business model ({data.business_model.status}){" "}
        <select aria-label="Business model" value={model} onChange={(e) => setModel(e.target.value)}>
          {data.business_models.map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </select>
      </label>
      {data.business_model.signals.length ? <p className="muted">{data.business_model.signals.join("; ")}</p> : null}
      <button type="button" onClick={update} disabled={!dirty || busy}>
        Update the drafts
      </button>
      <h3>Metrics</h3>
      <p className="muted">Edit the YAML to change one, or delete an entry to drop it.</p>
      {data.metrics.length ? null : (
        <p className="muted">
          No metric could be drafted from these columns. Changing a role above may let one be drafted; confirming goes on to a report that
          says why.
        </p>
      )}
      <ul>
        {data.metrics.map((m) => (
          <li key={m.id}>{m.text}</li>
        ))}
      </ul>
      <textarea
        aria-label="Metric definitions (YAML)"
        value={yaml}
        onChange={(e) => setYaml(e.target.value)}
        rows={18}
        spellCheck={false}
      />
      <button type="submit" disabled={dirty || busy} aria-busy={busy}>
        {busy ? "Working…" : "Confirm and continue"}
      </button>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
