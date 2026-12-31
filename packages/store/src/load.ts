// Writes one job's ingested and normalized data into the workspace (ARCHITECTURE §3): files, sources,
// one typed `t_<id>` table per source table (with `_row`, `_is_total`, `_period`), and quality issues.
import { StoreError } from "./errors.ts";
import { ident, sql } from "./sql.ts";
import { DUCKDB_TYPE, type IssueRow, type LoadInput, type NormalizedColumn, type NormalizedTable, tableName } from "./types.ts";
import type { Workspace } from "./workspace.ts";

const arr = (xs: readonly (string | number)[]) => JSON.stringify(xs);

export async function loadJob(ws: Workspace, input: LoadInput): Promise<void> {
  for (const f of input.files) {
    await ws.run(
      sql`INSERT INTO files VALUES (${f.id}, ${f.name}, ${f.sha256}, ${f.mime}, ${f.kind}, ${f.size}, ${f.status}, ${f.duplicate_of ?? null}, ${f.parent ?? null})`,
    );
  }
  for (const t of input.tables) await loadTable(ws, t);
  for (const s of input.sections) {
    await ws.run(sql`INSERT INTO sources (id, file_id, kind, external, page, section, char_start, char_end, text, meta)
      VALUES (${s.id}, ${s.file_id}, ${s.kind}, false, ${s.page ?? null}, ${arr(s.heading_path)}::VARCHAR[], ${s.char_start}, ${s.char_end}, ${s.text},
        ${s.meta ? JSON.stringify(s.meta) : null}::JSON)`);
  }
  await insertIssues(ws, input.issues);
}

export async function loadTable(ws: Workspace, t: NormalizedTable): Promise<void> {
  await ws.run(sql`INSERT INTO sources (id, file_id, kind, external, table_id, sheet, range_a1, hidden_sheet, header_rows, notes, transposed)
    VALUES (${t.id}, ${t.file_id}, 'table', false, ${tableName(t.id)}, ${t.sheet ?? null}, ${t.range}, ${t.hidden_sheet},
      ${arr(t.header_rows)}::INTEGER[], ${arr(t.notes)}::VARCHAR[], ${t.transposed})`);
  for (const [i, c] of t.columns.entries()) {
    await ws.run(
      sql`INSERT INTO table_columns VALUES (${t.id}, ${i}, ${c.name}, ${c.label}, ${c.letter}, ${c.type}, ${c.currency ?? null})`,
    );
  }
  const name = tableName(t.id);
  const columns = t.columns.map((c) => `${ident(c.name).quoted} ${DUCKDB_TYPE[c.type]}`).join(", ");
  // Column definitions are built only from checked identifiers and a fixed type map.
  await ws.run({
    text: `CREATE TABLE ${ident(name).quoted} (_row INTEGER NOT NULL, _is_total BOOLEAN NOT NULL, _period VARCHAR${columns ? `, ${columns}` : ""})`,
    params: [],
  });
  await ws.append(
    name,
    t.rows.map((r) => [r.row, r.is_total, r.period, ...r.values.map((v) => (typeof v === "number" && !Number.isFinite(v) ? null : v))]),
  );
}

/** Days of a table that another file has too, both ends included: by its date column, else by `_period`. */
export interface LeftOut {
  readonly column?: string;
  readonly from: string;
  readonly to: string;
}
const DAY = /^\d{4}(?:-(?:\d{2}(?:-\d{2})?|Q[1-4]|W\d{2}))?$/;

/**
 * Reads several loaded tables as one, `t_<id>`: a view, so no row is copied. A column a file lacks is empty in its rows.
 * `_member` is the table id a row came from.
 */
export async function loadUnion(
  ws: Workspace,
  id: string,
  columns: readonly NormalizedColumn[],
  members: readonly (Pick<NormalizedTable, "id" | "columns"> & { readonly skip?: readonly LeftOut[] })[],
): Promise<void> {
  for (const [i, m] of members.entries()) await ws.run(sql`INSERT INTO table_unions VALUES (${id}, ${i}, ${m.id})`);
  const parts = members.map((m) => {
    const has = new Set(m.columns.map((c) => c.name));
    const cols = columns.map((c) => {
      const name = ident(c.name).quoted;
      return `CAST(${has.has(c.name) ? name : "NULL"} AS ${DUCKDB_TYPE[c.type]}) AS ${name}`;
    });
    if (!/^T\d+$/.test(m.id)) throw new StoreError("BAD_IDENTIFIER", `not a table id: ${JSON.stringify(m.id)}`);
    // Only checked ids, checked identifiers and a fixed type map are built into the statement.
    const kept = (m.skip ?? []).map((s) => {
      if (!DAY.test(s.from) || !DAY.test(s.to)) throw new StoreError("BAD_IDENTIFIER", `not a day: ${JSON.stringify([s.from, s.to])}`);
      const day = s.column ? `left(CAST(${ident(s.column).quoted} AS VARCHAR), 10)` : "_period";
      return `coalesce(${day} NOT BETWEEN '${s.from}' AND '${s.to}', true)`;
    });
    return `SELECT '${m.id}' AS _member, _row, _is_total, _period${cols.map((c) => `, ${c}`).join("")} FROM ${ident(tableName(m.id)).quoted}${kept.length ? ` WHERE ${kept.join(" AND ")}` : ""}`;
  });
  await ws.run({ text: `CREATE VIEW ${ident(tableName(id)).quoted} AS ${parts.join(" UNION ALL ")}`, params: [] });
}

/** The member table ids of every table made by `loadUnion`, in order. */
export async function loadUnions(ws: Workspace): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const r of await ws.all<{ union_id: string; member_id: string }>(
    sql`SELECT union_id, member_id FROM table_unions ORDER BY union_id, position`,
  ))
    out.set(r.union_id, [...(out.get(r.union_id) ?? []), r.member_id]);
  return out;
}

/** The given table ids, and every table read from one of them: what is hidden in a file is hidden there too (security §3). */
export async function withUnionsOf(ws: Workspace, ids: Iterable<string>): Promise<Set<string>> {
  const out = new Set(ids);
  for (const [union, members] of await loadUnions(ws)) if (members.some((m) => out.has(m))) out.add(union);
  return out;
}

export async function insertIssues(ws: Workspace, issues: readonly IssueRow[]): Promise<void> {
  for (const q of issues) {
    await ws.run(sql`INSERT INTO quality_issues VALUES (${q.id}, ${q.kind}, ${q.severity}, ${q.message}, ${q.file_id ?? null}, ${q.source_id ?? null},
      ${q.sheet ?? null}, ${q.cell ?? null}, ${q.rows ? arr(q.rows) : null}::INTEGER[], ${q.page ?? null}, ${q.column_name ?? null},
      ${q.details === undefined ? null : JSON.stringify(q.details)}::JSON)`);
  }
}
