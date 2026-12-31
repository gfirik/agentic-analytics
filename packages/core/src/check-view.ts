// What a person checks before the analysis, in their own terms (interfaces §5): which column is the money, in which
// currency, and who bought what; or, before anything else, whether files with the same columns are one table.

import { withheld } from "@agentic-analytics/agent";
import { heldBack, loadCatalog, notCounted, runMetric } from "@agentic-analytics/metrics";
import {
  columnsWith,
  type FileGroup,
  isAmountType,
  isWordType,
  type ProfileSummary,
  type Role,
  type SemanticsSummary,
} from "@agentic-analytics/profile";
import { type CheckChoice, type CheckView, type MetricDef, screen } from "@agentic-analytics/schema";
import { ident, sql, tableName, type Workspace } from "@agentic-analytics/store";
import { product, sums, totalPerMember } from "./check.sql.ts";

type Table = ProfileSummary["tables"][number];

const MAX_EXAMPLES = 3;
const isDate = (type: string) => type === "date" || type === "datetime";

export async function checkView(
  ws: Workspace,
  profile: ProfileSummary,
  semantics: SemanticsSummary | undefined,
  defs: readonly MetricDef[],
  options: { readonly currency?: string; readonly quarantined: ReadonlySet<string> },
): Promise<CheckView | undefined> {
  const asked = heldBack(profile);
  if (asked) {
    const file = (id: string) => named(asked.files.find((f) => f.table_id === id));
    return {
      files: await filesOf(ws, asked.files),
      ...(asked.versions?.length
        ? {
            versions: asked.versions.map((v) => ({
              from: v.from,
              to: v.to,
              files: v.files.map((f) => ({
                ...f,
                ...file(f.table_id),
              })),
            })),
          }
        : {}),
      may_not_add: [...(asked.reasons ?? ["different_columns" as const])],
      can_add: asked.can_add ?? true,
      dates: [],
      numbers: [],
      words: [],
      price_times_quantity: false,
      currency_in_file: false,
    };
  }
  // The table the report is built on: the revenue's, else the first one measured, else the longest.
  const measured = (defs.find((d) => d.id === "revenue") ?? defs.find((d) => d.table))?.table;
  const table = profile.tables.find((t) => t.name === measured) ?? [...profile.tables].sort((a, b) => b.detail_rows - a.detail_rows)[0];
  if (!table || options.quarantined.has(table.table_id)) return undefined;
  const roles = semantics?.roles.find((r) => r.table_id === table.table_id) ?? { columns: [] };
  const shown = table.columns.filter((c) => !screen(c.label) && !screen(c.name));
  const names = new Set(shown.map((c) => c.name));
  /** The best column of the first of these roles that has one. */
  const byRole = (...wanted: Role[]) => wanted.flatMap((r) => columnsWith(roles, r)).find((c) => names.has(c));
  const [amount, price, quantity] = [byRole("amount"), byRole("unit_price"), byRole("quantity")];
  const times = !amount && price !== undefined && quantity !== undefined;

  const numeric = shown.filter((c) => isAmountType(c.type)).map((c) => c.name);
  const added = numeric.map((n) => ident(n).quoted);
  if (times) added.push(product(quantity, price));
  const totals = await totalsOf(ws, table.name, added);
  const total = new Map(numeric.map((n, i) => [n, totals[i]]));
  const choices = shown.map((c): CheckChoice => {
    const t = total.get(c.name);
    return {
      column: c.name,
      label: c.label,
      ...(t === undefined ? {} : { total: t }),
      ...(roles.columns.some((r) => r.column === c.name && r.source === "model") ? { suggested: true } : {}),
      examples: c.top_values.flatMap((v) => (screen(v.value) ? [] : [v.value])).slice(0, MAX_EXAMPLES),
    };
  });
  const typeOf = new Map(shown.map((c) => [c.name, c.type]));
  const of = (is: (type: string) => boolean) => choices.filter((c) => is(typeOf.get(c.column) ?? ""));
  const the = (key: "date" | "amount" | "customer" | "product", column: string | undefined) => {
    const c = choices.find((x) => x.column === column);
    return c ? { [key]: c } : {};
  };
  const group = profile.file_groups?.find((g) => g.table === table.name);
  const inFile = table.columns.find((c) => c.name === (amount ?? price))?.currency;
  const currency = inFile ?? options.currency;
  const leftOut = otherCurrencies(profile, table, amount ?? price);
  const others = notCounted(profile, defs).filter((t) => t !== table && !options.quarantined.has(t.table_id));
  // Rows marked as returned or cancelled are left out of the report's total, so they are left out of this one.
  const revenue = defs.find((d) => d.id === "revenue" && d.table === table.name && d.filters?.length && d.expression === amount);
  const kept = revenue ? await totalWithoutReturns(ws, revenue, defs) : undefined;
  if (amount && kept) total.set(amount, kept());
  const money = choices.find((c) => c.column === amount);
  if (money && kept) money.total = kept();
  const files = group
    ? await filesOf(ws, group.files, amount, table.name)
    : [{ ...factsOf(table), ...(amount ? totalField(total.get(amount)) : {}) }];
  const timesTotal = times ? totals.at(-1) : undefined;
  return {
    table: table.name,
    files: kept && group ? files.map((f, i) => ({ ...f, ...totalField(kept(group.files[i]?.table_id)) })) : files,
    ...(others.length ? { not_counted: await filesOf(ws, others.map(asFile)) } : {}),
    ...(kept ? { without_returns: true } : {}),
    ...the("date", byRole("transaction_date", "issue_date", "period", "snapshot_date") ?? table.date_column),
    ...the("amount", amount),
    price_times_quantity: times,
    ...(timesTotal === undefined ? {} : { price_times_quantity_total: timesTotal }),
    ...(currency ? { currency } : {}),
    currency_in_file: inFile !== undefined,
    ...(leftOut.length ? { other_currencies: leftOut } : {}),
    ...the("customer", byRole("customer", "customer_id")),
    ...the("product", byRole("product", "product_id", "product_group")),
    dates: of(isDate),
    numbers: of(isAmountType),
    words: of(isWordType),
  };
}

/** The rows a money column holds in other currencies, over all the files of its table (ingestion spec §6: left out, never converted). */
function otherCurrencies(profile: ProfileSummary, table: Table, column: string | undefined): NonNullable<CheckView["other_currencies"]> {
  const ids = new Set([table.table_id, ...(table.members ?? [])]);
  const out = new Map<string, { rows: number; total: number }>();
  for (const i of profile.issues) {
    if (i.kind !== "mixed_currency" || i.column_name !== column || !i.source_id || !ids.has(i.source_id)) continue;
    const left = (i.details as { left_out?: Record<string, { rows: number; total: number }> } | undefined)?.left_out ?? {};
    for (const [code, { rows, total }] of Object.entries(left)) {
      const had = out.get(code) ?? { rows: 0, total: 0 };
      if (!screen(code)) out.set(code, { rows: had.rows + rows, total: had.total + total });
    }
  }
  return [...out].map(([code, o]) => ({ code, rows: o.rows, total: Math.round(o.total * 100) / 100 }));
}

const asFile = (t: Table): FileGroup["files"][number] => ({
  table_id: t.table_id,
  file: t.file,
  ...(t.sheet === undefined ? {} : { sheet: t.sheet }),
  rows: t.detail_rows,
  first: t.date_first ?? "",
  last: t.date_last ?? "",
});

/** The revenue's own total, and that of each file, with the rows it leaves out left out. */
async function totalWithoutReturns(ws: Workspace, revenue: MetricDef, defs: readonly MetricDef[]): Promise<(member?: string) => number> {
  const catalog = await loadCatalog(ws);
  const all = { from: "0001-01", to: "9999-12", grain: "month" as const };
  const sum = async (member?: string) =>
    (await runMetric(ws, revenue.id, defs, catalog, { ...all, ...(member ? { member } : {}) })).reduce((a, r) => a + (r.value ?? 0), 0);
  const members = (catalog.get(revenue.table ?? "")?.members ?? []).flatMap((m) => catalog.get(m)?.id ?? []);
  const totals = new Map<string | undefined, number>([[undefined, await sum()]]);
  for (const m of members) totals.set(m, await sum(m));
  return (member) => totals.get(member) ?? 0;
}

const totalField = (total: number | undefined) => (total === undefined ? {} : { total });

async function totalsOf(ws: Workspace, table: string, expressions: readonly string[]): Promise<(number | undefined)[]> {
  if (!expressions.length) return [];
  const r = await ws.one<Record<string, number | null>>(sums(table, expressions));
  return expressions.map((_, i) => r?.[`s${i}`] ?? undefined);
}

/** A file's name and sheet as a person may be shown them: screened first. */
const named = (f: { readonly file: string; readonly sheet?: string | undefined } | undefined) => ({
  file: withheld(f?.file ?? ""),
  ...(f?.sheet ? { sheet: withheld(f.sheet) } : {}),
});

const factsOf = (t: Table) => ({
  ...named(t),
  rows: t.detail_rows,
  first: t.date_first ?? "",
  last: t.date_last ?? "",
});

/** Each file's rows and dates, with its total in the money column: the one named, else the file's own. */
async function filesOf(ws: Workspace, files: FileGroup["files"], amount?: string, union?: string): Promise<CheckView["files"]> {
  // Of files added together, what was counted from each: days that are in two of them are counted once.
  const counted = new Map(
    union && amount
      ? (await ws.all<{ id: string; total: number | null }>(totalPerMember(union, amount))).map((r) => [r.id, r.total ?? undefined])
      : [],
  );
  const own = new Map(
    (union && amount
      ? []
      : await ws.all<{ table_id: string; name: string }>(
          amount
            ? sql`SELECT table_id, name FROM table_columns WHERE name = ${amount}`
            : sql`SELECT r.table_id, r.column_name AS name FROM profile_roles r JOIN table_columns c ON c.table_id = r.table_id AND c.name = r.column_name
              WHERE r.role = 'amount' ORDER BY r.score, c.position DESC`,
        )
    ).map((r) => [r.table_id, r.name]),
  );
  const out: CheckView["files"] = [];
  for (const f of files) {
    const column = own.get(f.table_id);
    const [total] =
      union && amount ? [counted.get(f.table_id)] : column ? await totalsOf(ws, tableName(f.table_id), [ident(column).quoted]) : [];
    out.push({
      ...named(f),
      rows: f.rows,
      first: f.first,
      last: f.last,
      ...totalField(total),
    });
  }
  return out;
}
