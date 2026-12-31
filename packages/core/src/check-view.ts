// What a person checks before the analysis, in their own terms (interfaces §5): which column is the money, in which
// currency, and who bought what; or, before anything else, whether files with the same columns are one table.
import { withheld } from "@agentic-analytics/agent";
import { heldBack } from "@agentic-analytics/metrics";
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
      may_not_add: asked.reason ?? "different_columns",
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
  const sums = numeric.map((n) => ident(n).quoted);
  if (times) sums.push(`${ident(quantity).quoted} * ${ident(price).quoted}`);
  const totals = await totalsOf(ws, table.name, sums);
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
  const timesTotal = times ? totals.at(-1) : undefined;
  return {
    table: table.name,
    files: group
      ? await filesOf(ws, group.files, amount, table.name)
      : [{ ...factsOf(table), ...(amount ? totalField(total.get(amount)) : {}) }],
    ...the("date", byRole("transaction_date", "issue_date", "period", "snapshot_date") ?? table.date_column),
    ...the("amount", amount),
    price_times_quantity: times,
    ...(timesTotal === undefined ? {} : { price_times_quantity_total: timesTotal }),
    ...(currency ? { currency } : {}),
    currency_in_file: inFile !== undefined,
    ...the("customer", byRole("customer", "customer_id")),
    ...the("product", byRole("product", "product_id", "product_group")),
    dates: of(isDate),
    numbers: of(isAmountType),
    words: of(isWordType),
  };
}

const totalField = (total: number | undefined) => (total === undefined ? {} : { total });

/** One scan for every sum. The expressions are made of checked identifiers only. */
async function totalsOf(ws: Workspace, table: string, expressions: readonly string[]): Promise<(number | undefined)[]> {
  if (!expressions.length) return [];
  const r = await ws.one<Record<string, number | null>>({
    text: `SELECT ${expressions.map((e, i) => `CAST(sum(${e}) AS DOUBLE) AS s${i}`).join(", ")} FROM ${ident(table).quoted} WHERE NOT _is_total`,
    params: [],
  });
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
      ? (
          await ws.all<{ id: string; total: number | null }>({
            text: `SELECT _member AS id, CAST(sum(${ident(amount).quoted}) AS DOUBLE) AS total FROM ${ident(union).quoted} WHERE NOT _is_total GROUP BY _member`,
            params: [],
          })
        ).map((r) => [r.id, r.total ?? undefined])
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
