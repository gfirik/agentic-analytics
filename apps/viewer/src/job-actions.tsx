// What can be done with a job once it stops: resume or delete it, read and keep its report, ask about it.
import { noAnswer } from "@agentic-analytics/schema/stages";
import { type FormEvent, useEffect, useState } from "react";
import { type Api, type AskAnswer, errorText } from "./api.ts";

export function JobActions({
  api,
  jobId,
  failed,
  done = false,
  onResumed,
}: {
  api: Api;
  jobId: string;
  failed: boolean;
  done?: boolean;
  onResumed: () => void;
}) {
  const [busy, setBusy] = useState(false);
  /** What was clicked and waits for a yes. */
  const [ask, setAsk] = useState<"delete" | "change">();
  const [error, setError] = useState<string>();
  const run = async (f: () => Promise<void>, then: () => void) => {
    setBusy(true);
    setError(undefined);
    try {
      await f();
      then();
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
  };
  return (
    <div className="actions">
      {failed ? (
        <button type="button" disabled={busy} onClick={() => run(() => api.resume(jobId), onResumed)}>
          Try again
        </button>
      ) : null}
      {done && !ask ? (
        <button type="button" className="plain" onClick={() => setAsk("change")}>
          Change what was counted
        </button>
      ) : null}
      {ask === "change" ? (
        <>
          <span>You will be asked about your files again, and a new report will take this one's place.</span>
          <button type="button" disabled={busy} onClick={() => run(() => api.reopen(jobId), onResumed)}>
            Ask me again
          </button>
          <button type="button" className="quiet" onClick={() => setAsk(undefined)}>
            Keep this report
          </button>
        </>
      ) : null}
      {ask === "delete" ? (
        <>
          <span>Delete this report and its files for good?</span>
          <button
            type="button"
            className="danger"
            disabled={busy}
            onClick={() =>
              run(
                () => api.remove(jobId),
                () => {
                  location.hash = "#/";
                },
              )
            }
          >
            Delete for good
          </button>
          <button type="button" className="quiet" onClick={() => setAsk(undefined)}>
            Keep it
          </button>
        </>
      ) : null}
      {ask ? null : (
        <button type="button" className="plain" onClick={() => setAsk("delete")}>
          Delete this report
        </button>
      )}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A full-window view of the report and a download. The full view is a blank page holding the same sandboxed frame:
 * the report holds text from the person's files, so it never runs on this page's origin, where the token is kept.
 */
export function ReportLinks({ html, name }: { html: string; name: string }) {
  const [url, setUrl] = useState<string>();
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const made = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [html]);
  const open = () => {
    const w = window.open("", "_blank");
    setBlocked(!w);
    if (!w) return;
    w.opener = null;
    w.document.title = name;
    const frame = w.document.createElement("iframe");
    frame.title = "report";
    frame.setAttribute("sandbox", "allow-scripts allow-modals");
    frame.srcdoc = html;
    frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0;background:#fff";
    w.document.body.append(frame);
  };
  return (
    <div className="actions">
      <button type="button" className="quiet" onClick={open}>
        Open in a new tab
      </button>
      {url ? (
        <a href={url} download={`${name}.html`}>
          Download
        </a>
      ) : null}
      {blocked ? <p className="warning">The browser blocked the new tab. Allow pop-ups for this page, or download the report.</p> : null}
    </div>
  );
}

export function AskBox({ api, jobId }: { api: Api; jobId: string }) {
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState<{ question: string; answer: AskAnswer }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      setAsked({ question, answer: await api.ask(jobId, question) });
    } catch (err) {
      setError(errorText(err));
    }
    setBusy(false);
  };
  const answer = asked?.answer;
  return (
    <form onSubmit={submit} className="ask">
      <label htmlFor="question">Ask about this report</label>
      <div className="row">
        <input
          id="question"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Which customers bought less?"
          minLength={3}
          maxLength={500}
          required
        />
        <button type="submit" disabled={question.trim().length < 3 || busy} aria-busy={busy}>
          {busy ? "Checking…" : "Ask"}
        </button>
      </div>
      <div className="answers" aria-live="polite">
        {answer ? (
          <>
            <p className="muted">{asked.question}</p>
            {answer.texts.map((t) => (
              <p key={t}>{t}</p>
            ))}
            {answer.texts.length ? null : <p>{noAnswer(answer)}</p>}
            {answer.texts.length && answer.dropped.length ? (
              <p className="muted">{answer.dropped.length} of its sentences did not pass the checks and were left out.</p>
            ) : null}
          </>
        ) : null}
        {error ? <p className="error">{error}</p> : null}
      </div>
    </form>
  );
}
