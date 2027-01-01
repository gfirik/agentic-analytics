// When the files can be read in only one way, there is nothing to ask (interfaces §5): the job goes on without the check
// page, and the report says what was counted. One doubt is enough to ask. The list is strict on purpose: a page too many
// costs a click, a wrong total read as right costs trust in every number.

import { isAmountType, type ProfileSummary, type SemanticsSummary, type TableRoles } from "@agentic-analytics/profile";
import { type MetricDef, screen } from "@agentic-analytics/schema";
import { ident, sql, tableName, type Workspace } from "@agentic-analytics/store";
import { moneyFits, sums } from "./check.sql.ts";

/** Notes about the files that leave no doubt about the total. */
const HARMLESS: ReadonlySet<string> = new Set(["duplicate_file", "prefixed_id", "zero_amount"]);
/** Quantity × price must give the amount on this share of the rows. */
const LINES_FIT = 0.95;
/** Rows without a customer or a product, at most, before a person is asked. */
const MAX_NAMELESS = 0.1;

type Column = TableRoles["columns"][number];
/** Read from the column's header, by code; not guessed from its values, nor by a model. */
const byHeader = (c: Column) => c.evidence.some((e) => e.signal === "name") && !c.evidence.some((e) => e.signal === "model");

/** Why a person should look before the report is made; undefined when the files are plain. */
export async function doubt(
  ws: Workspace,
  profile: ProfileSummary,
  semantics: SemanticsSummary | undefined,
  defs: readonly MetricDef[],
): Promise<string | undefined> {
  const [table, ...others] = profile.tables;
  if (!table || others.length || profile.held?.length) return "there is not exactly one table";
  const groups = profile.file_groups ?? [];
  if (groups.some((g) => g.decision !== "added" || g.repeated?.length)) return "some days are in more than one file";
  if (profile.read_as?.renamed.length) return "a column was read under another name";
  const kind = semantics?.table_kinds.find((k) => k.table_id === table.table_id)?.kind;
  if (kind !== "sales_lines") return "the table may not be a list of sales";

  // A day-first or month-first question that other dates of the column decided is not a doubt (severity low).
  const issues = await ws.all<{ kind: string }>(
    sql`SELECT DISTINCT kind FROM quality_issues WHERE NOT (kind = 'date_format_ambiguity' AND severity = 'low')`,
  );
  const serious = issues.find((i) => !HARMLESS.has(i.kind));
  if (serious) return `the files have a problem: ${serious.kind}`;
  const held = await ws.one<{ n: number }>(sql`SELECT CAST(count(*) AS INTEGER) AS n FROM quarantine`);
  if (held?.n) return "a part of the files was set aside";

  const roles = semantics?.roles.find((r) => r.table_id === table.table_id)?.columns ?? [];
  const one = (role: string) => {
    const found = roles.filter((c) => c.role === role);
    return found.length === 1 && byHeader(found[0] as Column) ? (found[0] as Column).column : undefined;
  };
  const [amount, date, customer, product] = [one("amount"), one("transaction_date"), one("customer"), one("product")];
  if (!amount) return "it is not certain which column is the money";
  if (!date) return "it is not certain which column is the date of sale";
  if (!customer || !product) return "it is not certain who bought or what";
  if (table.columns.some((c) => screen(c.label))) return "a column name was set aside";
  const revenue = defs.find((d) => d.id === "revenue");
  if (revenue?.table !== table.name || revenue.expression !== amount) return "the money is not one column of the table";
  if (revenue.filters?.length) return "some rows are marked as returned or cancelled";
  // Another column of money (with and without VAT, a debt) could be the one the person means. A cost, a tax or a profit
  // that its header names could not.
  const [quantity, price] = [one("quantity"), one("unit_price")];
  const rival = roles.find((r) => {
    const type = table.columns.find((c) => c.name === r.column)?.type ?? "";
    return (
      ![amount, quantity, price].includes(r.column) && isAmountType(type) && (type === "currency" || r.role === "measure") && !byHeader(r)
    );
  });
  if (rival) return "there is another column that may be the money";

  const got = await ws.one<{ n: number; blank: number; fits: number; total: number | null }>(
    moneyFits(table.name, date, amount, quantity && price ? { quantity, price } : undefined),
  );
  // Sales without a customer or a product are in the total and in no list: worth a look when they are many.
  const nameless = table.columns.some(
    (c) => (c.name === customer || c.name === product) && c.non_null < table.detail_rows * (1 - MAX_NAMELESS),
  );
  if (nameless) return "many rows have no customer or no product";
  if (!got?.n || got.blank) return "some rows have no date or no amount";
  if (got.fits < got.n * LINES_FIT) return "quantity times price does not give the amount";

  // Every file added up on its own, as it was read, must come to what the joined table holds: nothing left out unsaid.
  const members = groups.flatMap((g) => g.files.map((f) => f.table_id));
  let apart = 0;
  for (const id of members) {
    const r = await ws.one<{ s0: number | null }>(sums(tableName(id), [ident(amount).quoted]));
    if (r?.s0 == null) return "a file has no total";
    apart += r.s0;
  }
  if (members.length && Math.abs(apart - (got.total ?? 0)) > Math.max(0.01, Math.abs(apart) * 1e-9))
    return "the files do not add up to the total";
  return undefined;
}
