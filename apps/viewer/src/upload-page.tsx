// The first page: drop the files, say where they go, and the reports made before.
import { ago, STATUS_WORDS } from "@agentic-analytics/schema/stages";
import { type FormEvent, useEffect, useState } from "react";
import { type About, type Api, ApiError, errorText, type JobSummary } from "./api.ts";
import { Failure } from "./failure.tsx";
import { filesName } from "./names.ts";
import { sampleFile } from "./sample.ts";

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

/**
 * Files picked in turns add up. The same file picked again is there once; another one with the same name ("Report.xlsx" of
 * each month's folder) is kept beside it under a name of its own.
 */
export function together(had: readonly File[], more: readonly File[]): File[] {
  const out = [...had];
  for (const f of more) {
    if (out.some((o) => o.size === f.size && o.lastModified === f.lastModified && baseName(o.name) === baseName(f.name))) continue;
    let name = f.name;
    for (let n = 2; out.some((o) => o.name === name); n++) name = f.name.replace(/(\.[^.]*)?$/, ` (${n})$1`);
    out.push(name === f.name ? f : new File([f], name, { type: f.type, lastModified: f.lastModified }));
  }
  return out;
}
/** Without the number `together` gave it. */
const baseName = (name: string) => name.replace(/ \(\d+\)(?=(?:\.[^.]*)?$)/, "");

/** "340 KB", "2.1 MB": enough to tell files apart. */
const size = (bytes: number) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(1)} MB`);
