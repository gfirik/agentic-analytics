// The PROFILE stage (ARCHITECTURE §2): normalize ingested tables, load the workspace, profile every table,
// run the implausibility rules and entity matching, and return the profile summary (`profile.json`) that
// metric drafting reads in M4.
import type { IngestResult, TableCheck } from "@agentic-analytics/ingest";
import type { NotAddedReason, SameColumnsChoice, VersionChoice } from "@agentic-analytics/schema";
import {
  type IssueRow,
  ident,
  insertIssues,
  loadJob,
  loadUnion,
  type NormalizedTable,
  type SectionRow,
  tableName,
  type Workspace,
} from "@agentic-analytics/store";
import { alignHeaders, type MergedName, mergeSpellings } from "./align.ts";
import { ASSUME_BELOW, type Entity, matchEntities } from "./entities.ts";
import { snakeCase } from "./names.ts";
import { type ColumnIssue, type Grain, normalizeTable } from "./normalize.ts";
import type { Skip, Versions } from "./overlaps.ts";
import { periodPartsCoverage, rowsPerMember } from "./profile.sql.ts";
import { inferBusinessModel } from "./roles/business.ts";
import { detectRoles, type TableRoles } from "./roles/detect.ts";
import { classifyTable, type KindResult } from "./roles/kinds.ts";
import type { SemanticsSummary } from "./roles/report.ts";
import { modelTables } from "./roles/revise.ts";
import { saveRoles, saveTableKind } from "./roles/store.ts";
import { runRules } from "./rules.ts";
import { type Candidate, canAdd, sameColumnGroups, unionColumns } from "./same-columns.ts";
import { profileTable, type TableProfile } from "./stats.ts";

export interface ProfileOptions {
  readonly grain?: Grain;
  /** Today's date (ISO), for the future-date rule. Injected so profiling is deterministic. */
  readonly today: string;
  /** The person's answer about files with the same columns (§7a): one table, or separate ones. Absent: decided by the rule. */
  readonly sameColumns?: SameColumnsChoice;
  /** What a person answered where two files tell the same days differently. */
  readonly versions?: readonly VersionChoice[];
}

/** Files or sheets with the same columns, in date order, and what was done with them (§7a). */
export interface FileGroup {
  readonly files: readonly {
    readonly table_id: string;
    readonly file: string;
    readonly sheet?: string;
    readonly rows: number;
    readonly first: string;
    readonly last: string;
  }[];
  /** `added`: read as the one table `table` (`t_u1`). `asked`: nothing was measured from them until a person answers. */
  readonly decision: "added" | "asked";
  readonly table?: string;
  /** Asked: why. Added: what spoke against it when a person said to add them all the same. */
  readonly reasons?: readonly NotAddedReason[];
  /** Added: days left out of a file because another one has them (`rows` counts what was read). */
  readonly repeated?: readonly Skip[];
  /** Asked, `versions`: the same days told differently by two files. */
  readonly versions?: readonly Versions[];
  /** Asked: whether a person's "add" can be carried out. */
  readonly can_add?: boolean;
}

export interface ProfileSummary {
  readonly grain: Grain;
  /** `transposed`: built from periods across the sheet's columns, with the titles that stood above it (`titles`). */
  readonly tables: (TableProfile & {
    file: string;
    sheet?: string;
    range: string;
    name: string;
    transposed?: boolean;
    titles?: readonly string[];
    /** The table ids it was added together from (§7a); they are not listed on their own. */
    members?: readonly string[];
  })[];
  /** Tables of an `asked` group: profiled, and left out of `tables` so that no one of them is measured as everything. */
  readonly held?: ProfileSummary["tables"];
  readonly file_groups?: readonly FileGroup[];
  /** How the files were read where they differ in a header or a spelling (§7b); the report says each. */
  readonly read_as?: {
    readonly renamed: readonly { readonly file: string; readonly sheet?: string; readonly from: string; readonly to: string }[];
    readonly merged: readonly MergedName[];
  };
  readonly issues: IssueRow[];
  readonly entities: Entity[];
  /** Things the report must carry as assumptions: unresolved date orders, uncertain entity links. */
  readonly assumptions: { readonly kind: string; readonly text: string; readonly refs: Record<string, unknown> }[];
  /** Column roles, table kinds and the business model (docs/specs/semantics.md): proposals, until a person confirms them. */
  readonly semantics: SemanticsSummary;
}

export async function profileJob(ws: Workspace, ingested: IngestResult, options: ProfileOptions): Promise<ProfileSummary> {
  const grain = options.grain ?? "month";
  const fileName = (id: string) => ingested.files.find((f) => f.id === id)?.name ?? id;
  const read = ingested.tables.map((t) => ({ region: t, ...normalizeTable(t, grain) }));
  // One layout and one spelling before anything is compared or counted (§7b).
  const aligned = alignHeaders(
    read.map((n) => n.table),
    fileName,
  );
  const spelled = mergeSpellings(aligned.tables);
  const normalized = read.map((n, i) => {
    const table = spelled.tables[i] as NormalizedTable;
    const at = n.table.columns.findIndex((c) => c.name === n.periodColumn);
    return { ...n, table, ...(at < 0 ? {} : { periodColumn: table.columns[at]?.name ?? n.periodColumn }) } as typeof n;
  });

  let issueSeq = 0;
  const nextId = () => `Q${++issueSeq}`;
  const issues: IssueRow[] = [];

  // Ingestion issues, attributed to the table whose range holds the cell when there is one.
  for (const i of ingested.issues) {
    const table =
      i.cell && i.sheet
        ? ingested.tables.find((t) => t.file_id === i.file_id && t.sheet === i.sheet && inRange(i.cell ?? "", t.range))
        : undefined;
    issues.push({
      id: nextId(),
      kind: i.kind,
      severity: i.severity,
      message: i.message,
      ...(i.cause ? { details: { cause: i.cause } } : {}),
      ...(i.file_id ? { file_id: i.file_id } : {}),
      ...(table ? { source_id: table.id } : {}),
      ...(i.sheet ? { sheet: i.sheet } : {}),
      ...(i.cell ? { cell: i.cell } : {}),
      ...(i.page ? { page: i.page } : {}),
    });
  }
  for (const n of normalized) for (const ci of n.issues) issues.push(columnIssue(nextId(), n.table, ci));
  // What ingestion noticed about how it read a table. A left-out column's header is kept in `details`; the column name
  // the report shows is its identifier form.
  for (const { region, table } of normalized)
    for (const c of region.checks ?? [])
      issues.push({
        id: nextId(),
        kind: c.kind,
        severity: c.severity,
        message: CHECK_MESSAGES[c.kind](c.column ?? ""),
        file_id: table.file_id,
        source_id: table.id,
        ...(table.sheet !== undefined ? { sheet: table.sheet } : {}),
        ...(c.column ? { column_name: snakeCase(c.column), details: { column: c.column } } : {}),
      });

  const emailOf = new Map(ingested.documents_meta.flatMap((m) => (m.email ? [[m.file_id, m.email] as const] : [])));
  const sections: SectionRow[] = ingested.documents.map((d) => {
    const meta = emailOf.get(d.file_id);
    return {
      id: d.id,
      file_id: d.file_id,
      kind: d.kind === "eml" ? "email" : "document",
      ...(d.page !== undefined ? { page: d.page } : {}),
      heading_path: d.heading_path,
      char_start: d.char_start,
      char_end: d.char_end,
      text: d.text,
      // Email headers feed the retrieval chunk prefix (retrieval spec §1).
      ...(meta ? { meta } : {}),
    };
  });
  await loadJob(ws, {
    files: ingested.files.map((f) => ({ ...f, mime: f.mime })),
    tables: normalized.map((n) => n.table),
    sections,
    issues,
  });
  await ws.append(
    "cell_written",
    spelled.written.map((w) => [w.table_id, w.row, w.column, w.written]),
  );

  const tables: ProfileSummary["tables"] = [];
  const allRoles: TableRoles[] = [];
  const kinds: KindResult[] = [];
  const ruleIssues: IssueRow[] = [];
  for (const n of normalized) {
    const profile = await profileTable(ws, n.table, n.periodColumn, options.today, grain);
    tables.push({
      ...profile,
      name: `t_${n.table.id.toLowerCase()}`,
      file: fileName(n.table.file_id),
      ...(n.table.sheet !== undefined ? { sheet: n.table.sheet } : {}),
      range: n.table.range,
      ...(n.table.transposed ? { transposed: true, titles: n.table.notes } : {}),
    });
    // Roles and the table kind (semantics §2–§3): proposals from the profile, stored next to it.
    const named = tables[tables.length - 1];
    const roles = await detectRoles(ws, n.table, profile);
    await saveRoles(ws, roles);
    // A table whose period is a year and a month column has no date column, but it has a date range: the job's
    // period range and the KPI pack read it (semantics §2.1 "Period parts").
    if (roles.period_parts && !profile.date_column && named) {
      const { year, month } = roles.period_parts;
      const cov = await ws.one<{ first: string | null; last: string | null }>(
        periodPartsCoverage(tableName(n.table.id), year, month, options.today),
      );
      if (cov?.first && cov.last) tables[tables.length - 1] = { ...named, date_first: cov.first, date_last: cov.last, grain: "month" };
    }
    const kind = await classifyTable(ws, roles, profile, [named?.name ?? "", named?.file ?? "", named?.sheet ?? ""].filter(Boolean));
    await saveTableKind(ws, kind);
    allRoles.push(roles);
    kinds.push(kind);
    for (const r of await runRules(ws, n.table, profile, options.today, {
      roles,
      kind: kind.kind,
      ...(n.periodColumn ? { dateColumn: n.periodColumn } : {}),
    })) {
      ruleIssues.push({
        id: nextId(),
        kind: r.kind,
        severity: r.severity,
        message: r.message,
        file_id: n.table.file_id,
        source_id: n.table.id,
        ...(n.table.sheet !== undefined ? { sheet: n.table.sheet } : {}),
        cell: `${r.letter}${r.row}`,
        rows: r.rows ? [...r.rows] : [r.row],
        column_name: r.column,
        details: r.details,
      });
    }
  }
  await insertIssues(ws, ruleIssues);
  const joined = await joinSameColumns(ws, normalized, tables, allRoles, kinds, issues, options, grain);
  const entities = await matchEntities(
    ws,
    normalized.map((n) => n.table),
  );

  const assumptions: ProfileSummary["assumptions"] = [];
  for (const i of issues) {
    const d = i.details as { assumed?: boolean } | undefined;
    if (i.kind === "date_format_ambiguity" && d?.assumed) {
      assumptions.push({
        kind: "date_order",
        text: `Dates in ${i.column_name} of ${fileName(i.file_id ?? "")}${i.sheet ? ` (${i.sheet})` : ""} are read day-first; no value decides the order.`,
        refs: { issue: i.id, source_id: i.source_id },
      });
    }
  }
  for (const e of entities) {
    for (const l of e.links) {
      if (l.confidence < ASSUME_BELOW) {
        assumptions.push({
          kind: "entity_link",
          text: `"${l.raw_value}" is treated as the same ${e.kind} as "${e.canonical_name}".`,
          refs: { entity: e.id, confidence: l.confidence },
        });
      }
    }
  }
  const business_model = await inferBusinessModel(ws, modelTables(joined.tables, joined.roles, joined.kinds));
  return {
    grain,
    tables: joined.tables,
    ...(joined.held.length ? { held: joined.held } : {}),
    ...(joined.groups.length ? { file_groups: joined.groups } : {}),
    ...(aligned.renamed.length || spelled.merged.length
      ? {
          read_as: {
            renamed: aligned.renamed.map((r) => {
              const t = spelled.tables.find((x) => x.id === r.table_id);
              return { file: fileName(t?.file_id ?? ""), ...(t?.sheet !== undefined ? { sheet: t.sheet } : {}), from: r.from, to: r.to };
            }),
            merged: spelled.merged,
          },
        }
      : {}),
    issues: [...issues, ...ruleIssues],
    entities,
    assumptions,
    semantics: { roles: joined.roles, table_kinds: joined.kinds, business_model },
  };
}

/**
 * Files with the same columns (§7a): a group that is one table cut in parts gets a view over its files and is profiled as
 * one table, in their place; a group that may not be is held back until a person answers.
 */
async function joinSameColumns(
  ws: Workspace,
  normalized: readonly { readonly table: NormalizedTable; readonly periodColumn?: string }[],
  tables: ProfileSummary["tables"],
  roles: TableRoles[],
  kinds: KindResult[],
  issues: readonly IssueRow[],
  options: ProfileOptions,
  grain: Grain,
): Promise<{
  tables: ProfileSummary["tables"];
  held: ProfileSummary["tables"];
  roles: TableRoles[];
  kinds: KindResult[];
  groups: FileGroup[];
}> {
  const out = {
    tables: [...tables],
    held: [] as ProfileSummary["tables"],
    roles: [...roles],
    kinds: [...kinds],
    groups: [] as FileGroup[],
  };
  if (options.sameColumns === "separate") return out;
  const candidates = tables.map((t, i): Candidate => {
    const order = issues.find((x) => x.source_id === t.table_id && x.kind === "date_format_ambiguity" && x.column_name === t.date_column)
      ?.details as { order: string } | undefined;
    return {
      table: (normalized[i] as (typeof normalized)[number]).table,
      profile: t,
      roles: roles[i] as TableRoles,
      kind: kinds[i] as KindResult,
      names: [t.file, t.sheet ?? ""],
      ...(order ? { dateOrder: order.order } : {}),
    };
  });
  for (const { members, reasons, repeats } of sameColumnGroups(candidates, options.versions)) {
    const ids = members.map((m) => m.table.id);
    const parts = ids.flatMap((id) => tables.filter((t) => t.table_id === id));
    const files = parts.map((t) => ({
      table_id: t.table_id,
      file: t.file,
      ...(t.sheet !== undefined ? { sheet: t.sheet } : {}),
      rows: t.detail_rows,
      first: t.date_first ?? "",
      last: t.date_last ?? "",
    }));
    out.tables = out.tables.filter((t) => !ids.includes(t.table_id));
    // "Add" is no answer to which of two versions is right: that takes `versions`.
    const mayAdd = !reasons.length || (options.sameColumns === "add" && canAdd(members) && !repeats?.versions.length);
    if (!mayAdd) {
      out.held = [...out.held, ...parts];
      out.groups.push({
        files,
        decision: "asked",
        reasons,
        can_add: canAdd(members),
        ...(repeats?.versions.length ? { versions: repeats.versions } : {}),
      });
      continue;
    }
    const skips = repeats?.skips ?? [];
    const id = `U${out.groups.filter((g) => g.table).length + 1}`;
    const first = (members[0] as Candidate).table;
    const { sheet: _sheet, ...rest } = first;
    const union: NormalizedTable = { ...rest, id, columns: unionColumns(members), rows: [] };
    await loadUnion(
      ws,
      id,
      union.columns,
      members.map((m) => ({
        ...m.table,
        skip: skips
          .filter((s) => s.table_id === m.table.id)
          .map((s) => ({ from: s.from, to: s.to, ...(m.profile.date_column ? { column: m.profile.date_column } : {}) })),
      })),
    );
    // The rows and days of a file that were read from it: the rest is in another one.
    const counted = new Map((await ws.all<{ id: string; n: number }>(rowsPerMember(tableName(id)))).map((r) => [r.id, r.n]));
    const periodColumn = (members[0] as Candidate).profile.date_column;
    const profile = await profileTable(ws, union, periodColumn, options.today, grain);
    const found = await detectRoles(ws, union, profile);
    await saveRoles(ws, found);
    const coverage = found.period_parts && !profile.date_column ? { date_first: files[0]?.first, date_last: files.at(-1)?.last } : {};
    const kind = await classifyTable(ws, found, profile, files.flatMap((f) => [f.file, f.sheet ?? ""]).filter(Boolean));
    await saveTableKind(ws, kind);
    out.tables.push({
      ...profile,
      ...(coverage.date_first && coverage.date_last ? { ...coverage, grain: "month" as const } : {}),
      name: tableName(id),
      file: `${files[0]?.file} … ${files.at(-1)?.file}`,
      range: "",
      ...(first.transposed ? { transposed: true, titles: parts.flatMap((t) => t.titles ?? []) } : {}),
      members: ids,
    } as ProfileSummary["tables"][number]);
    out.roles = [...out.roles.filter((r) => !ids.includes(r.table_id)), found];
    out.kinds = [...out.kinds.filter((k) => !ids.includes(k.table_id)), kind];
    out.groups.push({
      files: files.map((f) => ({ ...f, rows: counted.get(f.table_id) ?? 0 })),
      decision: "added",
      table: tableName(id),
      ...(reasons.length ? { reasons } : {}),
      ...(skips.length ? { repeated: skips } : {}),
    });
  }
  return out;
}

const CHECK_MESSAGES: Record<TableCheck["kind"], (column: string) => string> = {
  column_left_out: (column) => `column "${column}" is not a month and was left out of the months-across table`,
  repeated_period: () => "two columns name the same month, so the table was not turned into one row per month",
  possible_subtotals: () => "some rows equal the sum of the rows under them; they may be subtotals counted twice",
};

function columnIssue(id: string, t: NormalizedTable, ci: ColumnIssue): IssueRow {
  return {
    id,
    kind: ci.kind,
    severity: ci.severity,
    message: ci.message,
    file_id: t.file_id,
    source_id: t.id,
    ...(t.sheet !== undefined ? { sheet: t.sheet } : {}),
    ...(ci.rows.length === 1 ? { cell: `${ci.letter}${ci.rows[0]}` } : {}),
    rows: ci.rows,
    column_name: ci.column,
    ...(ci.details ? { details: ci.details } : {}),
  };
}

/** Whether an A1 cell lies inside an A1 range like "A1:F7". */
export function inRange(cell: string, range: string): boolean {
  const parse = (a: string) => {
    const m = /^([A-Z]+)(\d+)$/.exec(a);
    if (!m) return undefined;
    const col = [...(m[1] ?? "")].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
    return { col, row: Number(m[2]) };
  };
  const [from, to] = range.split(":").map(parse);
  const c = parse(cell);
  if (!c || !from) return false;
  const end = to ?? from;
  return c.col >= from.col && c.col <= end.col && c.row >= from.row && c.row <= end.row;
}
