// What a person checks before the analysis, in their own terms (interfaces §5): which column is the money, in which
// currency, and who bought what; or, before anything else, whether files with the same columns are one table.
import { withheld } from "@agentic-analytics/agent";
import { heldBack } from "@agentic-analytics/metrics";
import type { ProfileSummary, Role, SemanticsSummary } from "@agentic-analytics/profile";
import { type CheckChoice, type CheckView, type MetricDef, screen } from "@agentic-analytics/schema";
import { ident, sql, type Workspace } from "@agentic-analytics/store";

type Table = ProfileSummary["tables"][number];

const MAX_EXAMPLES = 3;
const NUMBERS = new Set(["integer", "decimal", "currency"]);
const DATES = new Set(["date", "datetime"]);
const WORDS = new Set(["category", "text", "id"]);

export async function checkView(
  ws: Workspace,
  profile: ProfileSummary,
  semantics: SemanticsSummary | undefined,
  defs: readonly MetricDef[],
  options: { readonly currency?: string; readonly quarantined: ReadonlySet<string> },
): Promise<CheckView | undefined> {
  const asked = heldBack(profile);
  if (asked)
    return {
      files: await Promise.all(asked.files.map(async (f) => fileOf(ws, profile, f.table_id, f))),
      may_not_add: asked.reason ?? "different_columns",
      dates: [],
      numbers: [],
      words: [],
      price_times_quantity: false,
      currency_in_file: false,
    };
  // The table the report is built on: the revenue's, else the first one measured, else the longest.
  const measured = (defs.find((d) => d.id === "revenue") ?? defs.find((d) => d.table))?.table;
  const table = profile.tables.find((t) => t.name === measured) ?? [...profile.tables].sort((a, b) => b.detail_rows - a.detail_rows)[0];
  if (!table || options.quarantined.has(table.table_id)) return undefined;
  const roles = semantics?.roles.find((r) => r.table_id === table.table_id)?.columns ?? [];
  const byRole = (...wanted: Role[]) => {
    const found = roles
      .filter((c) => wanted.includes(c.role))
      .sort((a, b) => wanted.indexOf(a.role) - wanted.indexOf(b.role) || b.score - a.score);
    return found.flatMap((r) => choices.find((c) => c.column === r.column) ?? [])[0];
  };
  const shown = table.columns.filter((c) => !screen(c.label) && !screen(c.name));
  const choices: (CheckChoice & { readonly type: string })[] = [];
  for (const c of shown) {
    const total = NUMBERS.has(c.type) ? await totalOf(ws, table, ident(c.name).quoted) : undefined;
    choices.push({
      column: c.name,
      label: c.label,
      type: c.type,
      ...(total === undefined ? {} : { total }),
      examples: c.top_values
        .map((v) => v.value)
        .filter((v) => !screen(v))
        .slice(0, MAX_EXAMPLES),
    });
  }
  const of = (types: ReadonlySet<string>): CheckChoice[] => choices.filter((c) => types.has(c.type)).map(({ type: _type, ...c }) => c);
  const plain = (c: (typeof choices)[number] | undefined) => (c ? of(new Set([c.type])).find((x) => x.column === c.column) : undefined);
  const [amount, price, quantity] = [byRole("amount"), byRole("unit_price"), byRole("quantity")];
  const customer = plain(byRole("customer", "customer_id"));
  const product = plain(byRole("product", "product_id", "product_group"));
  const date = plain(
    byRole("transaction_date", "issue_date", "period", "snapshot_date") ?? choices.find((c) => c.column === table.date_column),
  );
  const times = !amount && price !== undefined && quantity !== undefined;
  const files = table.members ?? [table.table_id];
  const group = profile.file_groups?.find((g) => g.table === table.name);
  const inFile = table.columns.find((c) => c.name === (amount ?? price)?.column)?.currency;
  const currency = inFile ?? options.currency;
  const product_total = times ? await totalOf(ws, table, `${ident(quantity.column).quoted} * ${ident(price.column).quoted}`) : undefined;
  return {
    table: table.name,
    files: await Promise.all(
      files.map((id) =>
        fileOf(
          ws,
          profile,
          id,
          group?.files.find((f) => f.table_id === id),
          amount?.column,
        ),
      ),
    ),
    ...(date ? { date } : {}),
    ...(amount ? { amount: plain(amount) as CheckChoice } : {}),
    price_times_quantity: times,
    ...(product_total === undefined ? {} : { price_times_quantity_total: product_total }),
    ...(currency ? { currency } : {}),
    currency_in_file: inFile !== undefined,
    ...(customer ? { customer } : {}),
    ...(product ? { product } : {}),
    dates: of(DATES),
    numbers: of(NUMBERS),
    words: of(WORDS),
  };
}

/** `expression` is made of checked identifiers only. */
async function totalOf(ws: Workspace, table: Pick<Table, "name">, expression: string): Promise<number | undefined> {
  const r = await ws.one<{ total: number | null }>({
    text: `SELECT CAST(sum(${expression}) AS DOUBLE) AS total FROM ${ident(table.name).quoted} WHERE NOT _is_total`,
    params: [],
  });
  return r?.total ?? undefined;
}

type FileFacts = { readonly file: string; readonly sheet?: string; readonly rows: number; readonly first: string; readonly last: string };

/** One file's rows, first and last date, and its total when the money column is known. */
async function fileOf(
  ws: Workspace,
  profile: ProfileSummary,
  id: string,
  known: FileFacts | undefined,
  amount?: string,
): Promise<CheckView["files"][number]> {
  const t = [...profile.tables, ...(profile.held ?? [])].find((x) => x.table_id === id);
  const f = known ?? {
    file: t?.file ?? id,
    ...(t?.sheet ? { sheet: t.sheet } : {}),
    rows: t?.detail_rows ?? 0,
    first: t?.date_first ?? "",
    last: t?.date_last ?? "",
  };
  const column =
    amount ??
    (
      await ws.one<{ column_name: string }>(
        sql`SELECT column_name FROM profile_roles WHERE table_id = ${id} AND role = 'amount' ORDER BY score DESC, column_name LIMIT 1`,
      )
    )?.column_name;
  const has =
    column !== undefined &&
    (await ws.one<{ n: number }>(sql`SELECT count(*)::INTEGER AS n FROM table_columns WHERE table_id = ${id} AND name = ${column}`))?.n;
  const total = has ? await totalOf(ws, { name: `t_${id.toLowerCase()}` }, ident(column).quoted) : undefined;
  return {
    file: withheld(f.file),
    ...(f.sheet ? { sheet: withheld(f.sheet) } : {}),
    rows: f.rows,
    first: f.first,
    last: f.last,
    ...(total === undefined ? {} : { total }),
  };
}
