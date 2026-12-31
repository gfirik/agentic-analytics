// The questions before the analysis, in the person's terms (interfaces §5): is this the money, in which currency, who
// bought what. An answer that changes something is sent at once and the calculations are drafted again from it. Files
// with the same columns that may not add up are asked about first, on their own.
import type { CheckChoice, CheckView, ConfirmView } from "@agentic-analytics/schema";
import { type SameColumnsChoice, whyNotAdded } from "@agentic-analytics/schema/stages";
import { useCallback, useEffect, useRef, useState } from "react";
import { type Api, errorText } from "./api.ts";

const COMMON = ["UZS", "USD", "EUR", "RUB", "KZT", "KGS", "TJS", "TRY", "GBP", "CNY"];
const NAMES = new Intl.DisplayNames(["en"], { type: "currency" });
const currencyName = (code: string) => `${code} · ${NAMES.of(code) ?? code}`;
const OTHERS = Intl.supportedValuesOf("currency").filter((c) => !COMMON.includes(c));

const number = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const count = (n: number, one: string) => `${number(n)} ${one}${n === 1 ? "" : "s"}`;
const day = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

type Role = "transaction_date" | "amount" | "customer" | "product";
type Change = { readonly column: string; readonly role: string };
type Send = (body: Record<string, unknown>) => Promise<void>;

const fileLabel = (f: { readonly file: string; readonly sheet?: string | undefined }) => (f.sheet ? `${f.file}, sheet ${f.sheet}` : f.file);

function Files({ files }: { files: CheckView["files"] }) {
  return (
    <ul className="files">
      {files.map((f) => (
        <li key={`${f.file}/${f.sheet ?? ""}`}>
          <strong>{fileLabel(f)}</strong>
          {f.rows === 0 ? ": already in another file, not counted again" : `: ${count(f.rows, "row")}`}
          {f.rows === 0 ? "" : f.first && f.last ? `, ${day(f.first)} to ${day(f.last)}` : ""}
          {f.total === undefined || f.rows === 0 ? "" : `, total ${number(f.total)}`}
        </li>
      ))}
    </ul>
  );
}

/** The same days told differently by two files: which one is right, for each such stretch of days. */
function Versions({
  versions,
  busy,
  failed,
  onAnswer,
}: {
  versions: NonNullable<CheckView["versions"]>;
  busy: boolean;
  failed: React.ReactNode;
  onAnswer: (answer: { files: string[]; use: readonly string[] }[]) => void;
}) {
  const [chosen, setChosen] = useState<Record<number, readonly string[]>>({});
  return (
    <section className="check-form">
      <h2>Which file is right?</h2>
      <p>These files have the same days in them, but some of the sales differ, as if one were corrected later.</p>
      {versions.map((v, i) => (
        <fieldset key={`${v.from}/${v.files.map((f) => f.table_id).join("/")}`} disabled={busy}>
          <legend>{v.from.length === 10 ? `${day(v.from)} to ${day(v.to)}` : v.from}</legend>
          {v.files.map((f) => (
            <label key={f.table_id} className="check">
              <input type="radio" name={`version-${i}`} onChange={() => setChosen({ ...chosen, [i]: [f.table_id] })} />
              <span>
                <strong>{fileLabel(f)}</strong>
                {`: ${count(f.rows, "row")}`}
                {f.total === undefined ? "" : `, total ${number(f.total)}`}
              </span>
            </label>
          ))}
          <label className="check">
            <input type="radio" name={`version-${i}`} onChange={() => setChosen({ ...chosen, [i]: v.files.map((f) => f.table_id) })} />
            <span>Both, they are different sales</span>
          </label>
        </fieldset>
      ))}
      <button
        type="button"
        disabled={busy || Object.keys(chosen).length < versions.length}
        onClick={() => onAnswer(versions.map((v, i) => ({ files: v.files.map((f) => f.table_id), use: chosen[i] ?? [] })))}
      >
        Use this
      </button>
      {failed}
    </section>
  );
}

/** One column to choose. The first option is the state now; choosing sends the answer. */
function Pick({
  label,
  choices,
  value,
  none,
  busy,
  onPick,
}: {
  label: string;
  choices: readonly CheckChoice[];
  value: string;
  none: string;
  busy: boolean;
  onPick: (column: string) => void;
}) {
  return (
    <select aria-label={label} value={value} disabled={busy} onChange={(e) => onPick(e.target.value)}>
      <option value="">{none}</option>
      {choices.map((c) => (
        <option key={c.column} value={c.column}>
          {c.label}
          {c.total !== undefined ? ` (total ${number(c.total)})` : c.examples.length ? ` (${c.examples.join(", ")})` : ""}
        </option>
      ))}
    </select>
  );
}

/** Loads what to ask, sends each answer, and moves on when the person agrees. */
export function CheckForm({
  api,
  jobId,
  onConfirmed,
  advanced,
}: {
  api: Api;
  jobId: string;
  onConfirmed: () => void;
  /** Every column and calculation, for who wants them; also the whole form when there is nothing plain to ask. */
  advanced: React.ReactNode;
}) {
  const [data, setData] = useState<ConfirmView>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  /** As last read: an answer sent after another one must not carry what the page showed before it. */
  const latest = useRef<ConfirmView>(undefined);
  const load = useCallback(async () => {
    latest.current = await api.metrics(jobId);
    setData(latest.current);
  }, [api, jobId]);
  useEffect(() => {
    load().catch((err: unknown) => setError(errorText(err)));
  }, [load]);
  const [starting, setStarting] = useState(false);
  const running = useRef<Promise<boolean>>(Promise.resolve(true));
  /** Sends an answer; whether it went through. */
  const attempt = (f: () => Promise<void>, stay = false) => {
    const once = async () => {
      setBusy(true);
      setError(undefined);
      try {
        await f();
        if (!stay) setBusy(false);
        return true;
      } catch (err) {
        setError(errorText(err));
        setBusy(false);
        return false;
      }
    };
    const answer = once();
    running.current = answer;
    // Only who waited for this answer hears that it failed; the next click starts afresh.
    void answer.then((went) => {
      if (!went && running.current === answer) running.current = Promise.resolve(true);
    });
    return answer;
  };
  // JSON is valid YAML, so a body needs no writer here.
  const send: Send = (body) => api.confirm(jobId, JSON.stringify({ version: 1, ...body }));
  const finish = (body: Parameters<Send>[0]) =>
    attempt(async () => {
      await send(body);
      onConfirmed();
    }, true);
  const failed = error ? (
    <p className="error" role="alert">
      {error}
    </p>
  ) : null;
  if (!data) return failed ?? <p className="muted">Reading your columns…</p>;
  const check = data.check;
  if (!check) return <>{advanced}</>;

  if (check.versions?.length)
    return (
      <Versions versions={check.versions} busy={busy} failed={failed} onAnswer={(versions) => finish({ same_columns: "add", versions })} />
    );

  if (check.may_not_add) {
    const answer = (same_columns: SameColumnsChoice) => finish({ same_columns });
    return (
      <section className="check-form">
        <h2>{check.can_add ? "Should these files be added together?" : "These files can't be added together"}</h2>
        <p>They have the same columns, but {whyNotAdded(check.may_not_add)}.</p>
        <Files files={check.files} />
        <div className="actions">
          {check.can_add ? (
            <button type="button" disabled={busy} onClick={() => answer("add")}>
              Yes, add them together
            </button>
          ) : null}
          <button type="button" className="quiet" disabled={busy} onClick={() => answer("separate")}>
            {check.can_add ? "No, use only one of them" : "Use only one of them"}
          </button>
        </div>
        <p className="muted">If you are not sure, start again with only the file you trust.</p>
        {failed}
      </section>
    );
  }

  const table = check.table ?? "";
  const roles = (changes: readonly Change[]) => changes.map((c) => ({ table, ...c }));
  /** The new column takes the role; the old one steps back, so there are never two. */
  const pick = (role: Role, was: CheckChoice | undefined, back: string) => (column: string) =>
    attempt(async () => {
      const changes = [...(was ? [{ column: was.column, role: column ? back : "none" }] : []), ...(column ? [{ column, role }] : [])];
      if (!changes.length) return;
      await send({ roles: roles(changes) });
      await load();
    });
  const currency = (code: string) =>
    attempt(async () => {
      await send({ currency: code });
      await load();
    });
  const agree = async () => {
    setStarting(true);
    // A click right after a choice in a list lands while that choice is still being sent: it waits instead of being lost.
    const went =
      (await running.current) &&
      (await attempt(async () => {
        const now = latest.current ?? data;
        const asked = now.check;
        // Only what was asked is confirmed. The other columns' roles stay the engine's assumptions, and the report says so.
        const shown = [asked?.date, asked?.amount, asked?.customer, asked?.product].flatMap((c) => (c ? [c.column] : []));
        const kept = now.roles.filter((r) => r.table === table && shown.includes(r.column));
        const block = kept.length ? `roles: ${JSON.stringify(kept.map(({ column, role }) => ({ table, column, role })))}\n` : "";
        await api.confirm(jobId, `${now.metrics_yaml.trimEnd()}\n${block}`);
        onConfirmed();
      }, true));
    if (!went) setStarting(false);
  };
  const money = check.amount !== undefined || check.price_times_quantity;
  return (
    <section className="check-form" aria-busy={busy}>
      <h2>Check {check.date ? "three" : "four"} things before we start</h2>
      <Files files={check.files} />
      {check.not_counted ? (
        <div className="notice">
          <p>
            Not counted, because the columns are not the same as in the files above. To have them counted, give them the same headers and
            start again.
          </p>
          <Files files={check.not_counted} />
        </div>
      ) : null}
      {check.without_returns ? <p className="muted">Rows marked as returned or cancelled are left out of these totals.</p> : null}
      <ol>
        <li>
          <h3>{money ? "Is this the money you earned from each sale?" : "Which column is the money you earned from each sale?"}</h3>
          {check.price_times_quantity ? (
            <p>
              Your file has no column for it, so it is the quantity times the price
              {check.price_times_quantity_total === undefined ? "" : `: total ${number(check.price_times_quantity_total)}`}.
            </p>
          ) : null}
          <Pick
            label="The money column"
            choices={check.numbers}
            value={check.amount?.column ?? ""}
            none={check.price_times_quantity ? "Quantity times price" : "No column"}
            busy={busy}
            onPick={pick("amount", check.amount, "measure")}
          />
        </li>
        <li>
          <h3>Which currency is it in?</h3>
          {check.currency_in_file ? <p>{currencyName(check.currency ?? "")}, as your file says.</p> : null}
          {check.other_currencies ? (
            <p className="notice">
              Not counted: {check.other_currencies.map((o) => `${o.rows} rows in ${o.code} (${number(o.total)})`).join(", ")}. Amounts in
              different currencies are not added together.
            </p>
          ) : null}
          {check.currency_in_file ? null : (
            <select aria-label="Currency" value={check.currency ?? ""} disabled={busy} onChange={(e) => currency(e.target.value)}>
              {check.currency ? null : <option value="">Not sure</option>}
              {[...COMMON, ...OTHERS].map((c) => (
                <option key={c} value={c}>
                  {currencyName(c)}
                </option>
              ))}
            </select>
          )}
        </li>
        <li>
          <h3>Do these columns say who bought and what?</h3>
          {check.customer?.suggested || check.product?.suggested ? (
            <p className="notice">The column names did not say it, so the AI made a guess. Please check it: it can mix up the two.</p>
          ) : null}
          <div className="who">
            <span>Customer</span>
            <Pick
              label="The customer column"
              choices={check.words}
              value={check.customer?.column ?? ""}
              none="No column says who"
              busy={busy}
              onPick={pick("customer", check.customer, "dimension")}
            />
          </div>
          <div className="who">
            <span>Product</span>
            <Pick
              label="The product column"
              choices={check.words}
              value={check.product?.column ?? ""}
              none="No column says what"
              busy={busy}
              onPick={pick("product", check.product, "dimension")}
            />
          </div>
        </li>
        {check.date ? null : (
          <li>
            <h3>Which column has the date of sale?</h3>
            {check.dates.length ? (
              <Pick
                label="The date column"
                choices={check.dates}
                value=""
                none="Choose a column"
                busy={busy}
                onPick={pick("transaction_date", undefined, "none")}
              />
            ) : (
              <p className="warning">
                No column holds dates. Nothing can be compared over time without them. Export the list of sales instead of a totals report:
                one row for each sale, with its date, customer, product and amount.
              </p>
            )}
          </li>
        )}
      </ol>
      {data.metrics.length ? null : (
        <p className="warning">
          Nothing can be calculated from these answers yet. Choose the money column, or go on to a report that says why.
        </p>
      )}
      <button type="button" onClick={agree} disabled={starting}>
        {starting ? "Working…" : "Looks right, make my report"}
      </button>
      {failed}
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>Advanced: all columns and calculations</summary>
        {open ? advanced : null}
      </details>
    </section>
  );
}
