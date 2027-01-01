// Every column and calculation on one form, for who wants them.
import type { ConfirmView } from "@agentic-analytics/schema";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { type Api, errorText } from "./api.ts";
import { Failure } from "./failure.tsx";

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
