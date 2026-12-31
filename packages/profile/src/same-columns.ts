// Files (or sheets) with the same columns: twelve monthly exports are one table cut in twelve, but a plan next to the
// actuals, two branches or month-end running totals are not (ingestion spec §7a). Added together only when nothing says
// otherwise: a wrong sum looks as sure of itself as a right one.
import type { NotAddedReason, VersionChoice } from "@agentic-analytics/schema";
import type { NormalizedColumn, NormalizedTable, NormalizedValue } from "@agentic-analytics/store";
import { categoryLike } from "./normalize.ts";
import { type Overlaps, overlaps } from "./overlaps.ts";
import type { TableRoles } from "./roles/detect.ts";
import { columnsWith, type KindResult, PLAN_WORD, type TableKind } from "./roles/kinds.ts";
import { CUMULATIVE_NAME } from "./rules.ts";
import type { TableProfile } from "./stats.ts";

export interface Candidate {
  readonly table: NormalizedTable;
  readonly profile: TableProfile;
  readonly roles: TableRoles;
  readonly kind: KindResult;
  /** File and sheet names. */
  readonly names: readonly string[];
  /** How the period column's dates were read, when some could be read two ways. */
  readonly dateOrder?: string;
}

export interface Group {
  readonly members: readonly Candidate[];
  /** Why they may not be parts of one table, every reason; none: they are. */
  readonly reasons: readonly NotAddedReason[];
  /** The days that are in two of the files. */
  readonly repeats?: Overlaps;
}

/** Balances, bills and budgets are not parts of one sales table whatever their columns are. */
const ADDABLE: ReadonlySet<TableKind> = new Set(["sales_lines", "period_summary", "invoices", "other"]);
/** The three are told apart by how unique the rows are, which a short month can get wrong. */
const LINES: ReadonlySet<TableKind> = new Set(["sales_lines", "period_summary", "other"]);

const ROLE_WORDS = {
  plan: PLAN_WORD,
  returns: /(?<!\p{L})(?:refunds?|returns?|returned)(?!\p{L})|возврат|qaytar/iu,
  purchases: /(?<!\p{L})(?:purchases?|purchasing|bought|suppliers?|expenses?|costs?)(?!\p{L})|закуп|поставщик|расход|(?<!\p{L})xarid/iu,
} as const;
export type FileRole = keyof typeof ROLE_WORDS | "plain";

/** What a file says it is by its name: a plan, returns or purchases, else nothing in particular. */
export function fileRole(names: readonly string[]): FileRole {
  const text = names.join(" ").replace(/_/g, " ");
  return (Object.keys(ROLE_WORDS) as (keyof typeof ROLE_WORDS)[]).find((k) => ROLE_WORDS[k].test(text)) ?? "plain";
}

/** Columns that only one file has beyond this share make it another table, not the same one with a change. */
const NEAR = 0.6;
/** Medians this far apart are another unit (units against thousands), not a better month. */
const SCALE = 50;

/** The money, wherever its column stands; the quantity of a list without any. */
const amountOf = (c: Candidate): string | undefined => columnsWith(c.roles, "amount")[0] ?? columnsWith(c.roles, "quantity")[0];
const columnSet = (c: Candidate) => new Set(c.table.columns.map((x) => x.name));

function likeness(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  const shared = [...a].filter((x) => b.has(x)).length;
  return shared / (a.size + b.size - shared);
}

/** Every period a table has rows in: from its rows, or from its first to its last month when a year and a month column date it. */
function periodsOf(c: Candidate): string[] {
  const own = new Set(c.table.rows.flatMap((r) => (!r.is_total && r.period ? [r.period] : [])));
  if (own.size || !c.profile.date_first || !c.profile.date_last) return [...own].sort();
  const month = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1;
  const [from, to] = [month(c.profile.date_first), month(c.profile.date_last)];
  return Array.from({ length: to - from + 1 }, (_, i) => {
    const n = from + i;
    return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
  });
}

const overlap = (members: readonly Candidate[]): boolean => {
  const all = members.flatMap(periodsOf);
  return new Set(all).size !== all.length;
};

const FAMILY: Record<string, string> = {
  integer: "number",
  decimal: "number",
  currency: "number",
  percent: "percent",
  date: "date",
  datetime: "date",
  boolean: "boolean",
  category: "words",
  id: "words",
  text: "words",
};
const isEmpty = (c: Candidate, column: string) => (c.profile.columns.find((x) => x.name === column)?.non_null ?? 0) === 0;

/** The types a column has in the files that have a value in it. */
const typesOf = (members: readonly Candidate[], column: string): NormalizedColumn[] =>
  members.flatMap((m) => (isEmpty(m, column) ? [] : m.table.columns.filter((c) => c.name === column)));

/**
 * Whether the files look like the same total growing month after month: one figure per customer (or one date) a file, and
 * nearly every figure at least as large as in the file before it. Within a calendar year, where such totals start again.
 */
function runningTotals(members: readonly Candidate[]): boolean {
  const amount = amountOf(members[0] as Candidate);
  if (!amount) return false;
  if (CUMULATIVE_NAME.test(members[0]?.table.columns.find((c) => c.name === amount)?.label ?? "")) return true;
  const key = columnsWith((members[0] as Candidate).roles, "customer_id", "customer", "product_id", "product", "location")[0];
  const files: { year: string; sums: Map<string, number> }[] = [];
  for (const m of members) {
    const at = (name: string | undefined) => m.table.columns.findIndex((c) => c.name === name);
    const [a, k, d] = [at(amount), at(key), at(m.profile.date_column)];
    const sums = new Map<string, number>();
    const dates = new Set<NormalizedValue | undefined>();
    let rows = 0;
    for (const r of m.table.rows) {
      const v = r.values[a];
      if (r.is_total || typeof v !== "number") continue;
      rows++;
      dates.add(d < 0 ? r.period : r.values[d]);
      const who = k < 0 ? "" : String(r.values[k] ?? "");
      sums.set(who, (sums.get(who) ?? 0) + v);
      // Lines, not one figure per customer: neither can turn false again.
      if (dates.size > 1 && sums.size < rows) return false;
    }
    files.push({ year: m.profile.date_first?.slice(0, 4) ?? "", sums });
  }
  let [up, down, same] = [0, 0, 0];
  for (const [i, f] of files.entries()) {
    const before = files[i - 1];
    if (!before || before.year !== f.year) continue;
    for (const [who, v] of f.sums) {
      const was = before.sums.get(who);
      if (was === undefined) continue;
      if (v > was) up++;
      else if (v < was) down++;
      else same++;
    }
  }
  const pairs = up + down + same;
  return pairs > 0 && up >= pairs / 2 && down <= pairs / 10;
}

function whyNot(members: readonly Candidate[], repeats: Overlaps | undefined): NotAddedReason[] {
  const out: NotAddedReason[] = [];
  const [first] = members as [Candidate];
  const names = columnSet(first);
  if (members.some((m) => likeness(names, columnSet(m)) < 1)) out.push("different_columns");
  const kinds = new Set(members.map((m) => (LINES.has(m.kind.kind) ? "lines" : m.kind.kind)));
  if (kinds.size > 1) out.push("different_kind");
  if (!sameTypes(members)) out.push("different_types");
  if (first.table.columns.some((c) => new Set(typesOf(members, c.name).map((x) => x.currency ?? "")).size > 1)) out.push("currency");
  const orders = members.flatMap((m) => (m.dateOrder ? [m.dateOrder] : []));
  if (new Set(orders).size > 1) out.push("date_order");
  if (repeats?.versions.length) out.push("versions");
  if (repeats ? repeats.unlike : overlap(members)) out.push("same_period");
  const amount = amountOf(first);
  const medians = members.flatMap((m) => {
    const v = m.profile.columns.find((c) => c.name === amount)?.median;
    return v ? [Math.abs(v)] : [];
  });
  if (medians.length > 1 && Math.max(...medians) / Math.min(...medians) >= SCALE) out.push("scale");
  if (runningTotals(members)) out.push("running_totals");
  return out;
}

/** The files that may be parts of one table, in date order, and why each group is not one when something speaks against it. */
export function sameColumnGroups(tables: readonly Candidate[], choices?: readonly VersionChoice[]): Group[] {
  const open = tables.filter((t) => ADDABLE.has(t.kind.kind) && t.profile.date_first);
  const groups: Candidate[][] = [];
  for (const t of open) {
    const at = groups.find(([g]) => {
      const first = g as Candidate;
      if (fileRole(first.names) !== fileRole(t.names)) return false;
      const alike = likeness(columnSet(first), columnSet(t));
      const sameAmount = amountOf(first) === amountOf(t);
      if (alike === 1) return sameAmount;
      // Nearly the same columns: a later month with a new column, or with its amount under another name (asked about: left
      // out without a word, its sales would be missing from the total), unless the two cover the same months (orders and
      // payments of one shop), which are two tables.
      return (
        alike >= NEAR &&
        (sameAmount || amountOf(first) !== undefined) &&
        first.profile.date_column === t.profile.date_column &&
        !overlap([first, t])
      );
    });
    if (at) at.push(t);
    else groups.push([t]);
  }
  return groups
    .filter((g) => g.length > 1 && g.some(amountOf))
    .map((g) => {
      const members = [...g].sort((a, b) => (a.profile.date_first ?? "").localeCompare(b.profile.date_first ?? ""));
      // Rows dated only by a year and a month column are not compared: there a month in two files is asked about.
      const repeats = members.every((m) => m.profile.date_column || m.table.rows.some((r) => r.period))
        ? overlaps(members, amountOf(members[0] as Candidate), choices)
        : undefined;
      return { members, ...(repeats ? { repeats } : {}), reasons: whyNot(members, repeats) };
    });
}

/** One column of the added table, from the same column of its files. */
function unionColumn(members: readonly Candidate[], name: string): NormalizedColumn {
  const all = members.flatMap((m) => m.table.columns.filter((c) => c.name === name));
  const filled = typesOf(members, name);
  const from = filled.length ? filled : all;
  const has = (type: string) => from.find((c) => c.type === type);
  const base = has("currency") ?? has("decimal") ?? has("integer") ?? has("percent") ?? has("datetime") ?? has("date") ?? has("id");
  const first = from[0] as NormalizedColumn;
  if (base) return { ...first, type: base.type, ...(base.currency ? { currency: base.currency } : {}) };
  if (!has("category") && !has("text")) return first;
  // Forty customers a month are names in every file and a grouping only over the year.
  const values = members.flatMap((m) => {
    const i = m.table.columns.findIndex((c) => c.name === name);
    return i < 0 ? [] : m.table.rows.flatMap((r) => (r.is_total || r.values[i] == null ? [] : [String(r.values[i])]));
  });
  return { ...first, type: categoryLike(first.label, values) ? "category" : "text" };
}

const columnNames = (members: readonly Candidate[]) => [...new Set(members.flatMap((m) => m.table.columns.map((c) => c.name)))];

export function unionColumns(members: readonly Candidate[]): NormalizedColumn[] {
  return columnNames(members).map((n) => unionColumn(members, n));
}

/** Whether a person's "add" can be carried out: there is one type for each column, and no sum of dollars and euros. */
export const canAdd = (members: readonly Candidate[]): boolean =>
  sameTypes(members) &&
  columnNames(members).every((n) => new Set(typesOf(members, n).flatMap((c) => (c.currency ? [c.currency] : []))).size <= 1);

/** Every file has the amount, and a column that is a date here and words there has no common type. */
const sameTypes = (members: readonly Candidate[]): boolean =>
  // Without the amount column a file would be in the table and not in its total.
  new Set(members.map(amountOf)).size <= 1 &&
  columnNames(members).every((n) => new Set(typesOf(members, n).map((x) => FAMILY[x.type])).size <= 1);
