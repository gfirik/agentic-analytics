// Columns the code could not name (semantics §2.6): a model reads the headers and the shape of a few values, never the
// values themselves, and says which column may be the customer, the product, the quantity or the price. It answers with
// column numbers only, so nothing it writes reaches the report. Code checks the answer, and a person is always asked.
import type { ModelClient } from "@agentic-analytics/models";
import { isNumeric, type ProfileSummary, type RoleEdit, type TableRoles } from "@agentic-analytics/profile";
import { screen } from "@agentic-analytics/schema";
import { z } from "zod";
import { data, renderPrompt } from "./prompts.ts";

type Table = ProfileSummary["tables"][number];

const ASKED = ["customer", "product", "quantity", "unit_price"] as const;
const index = z.number().int().nullable();
const Answer = z.object({ customer: index, product: index, quantity: index, unit_price: index });

/** At most this many tables of a job are asked about, one call each. */
export const MAX_ASKED_TABLES = 3;
const MAX_COLUMNS = 40;
const SAMPLES = 3;
/** An email address, or a run of digits as long as a phone number, sitting where a header should be. */
const CONTACT = /@|(?:\d[\s()+-]*){7,}/;

/** Columns only their values were read of: the header matched no word the code knows. */
const VAGUE: ReadonlySet<string> = new Set(["none", "dimension", "measure"]);
const open = (r: TableRoles) =>
  new Set(r.columns.filter((c) => VAGUE.has(c.role) && !c.evidence.some((e) => e.signal === "name")).map((c) => c.column));
const isText = (t: string) => t === "text" || t === "category" || t === "id";

/** Whether the code is unsure in a way a header reader can help with: no customer or no product, and a column left over. */
export function unread(table: Table, roles: TableRoles): boolean {
  if (!table.date_column) return false;
  const has = (...wanted: string[]) => roles.columns.some((c) => wanted.includes(c.role));
  const left = open(roles);
  const words = table.columns.some((c) => left.has(c.name) && isText(c.type) && c.distinct_count > 1);
  return words && (!has("customer", "customer_id") || !has("product", "product_id"));
}

/** What the model sees of a table: no names, numbers, notes or file names. */
export function shapes(table: Table, roles: TableRoles) {
  const known = new Map(roles.columns.map((c) => [c.column, c.role]));
  return table.columns.slice(0, MAX_COLUMNS).flatMap((c, i) => {
    if (screen(c.label) || CONTACT.test(c.label)) return [];
    const role = known.get(c.name);
    return [
      {
        i,
        header: c.label.slice(0, 60),
        type: c.type,
        distinct_pct: table.detail_rows ? Math.round((100 * c.distinct_count) / table.detail_rows) : 0,
        samples: c.top_values
          .slice(0, SAMPLES)
          .map((v, n) =>
            isText(c.type)
              ? `text-${n + 1} (${v.value.length} chars, ${v.value.trim().split(/\s+/).length} words)`
              : v.value.replace(/\d/g, "9").slice(0, 20),
          ),
        ...(role && !VAGUE.has(role) ? { known: role } : {}),
      },
    ];
  });
}

/** A company's legal form as its name carries it. Short Latin ones that are also words of a product ("IP camera") are left out. */
const COMPANY = /(?<![\p{L}\p{N}])(?:ООО|ОАО|ЗАО|ПАО|АО|ИП|ТОО|ОсОО|МЧЖ|LLC|Ltd|GmbH|Inc|MCHJ|OOO|OAO|ZAO)(?![\p{L}\p{N}])/iu;
const companies = (c: Table["columns"][number]) => c.top_values.filter((v) => COMPANY.test(v.value)).length;

/** The model never sees a value, so it can mix up who and what. Companies buy; a product is not an LLC. */
function whoAndWhat(table: Table, edits: readonly RoleEdit[]): RoleEdit[] {
  const named = (role: string) => table.columns.find((c) => edits.some((e) => e.role === role && e.column === c.name));
  const [customer, product] = [named("customer"), named("product")];
  if (!customer || !product || companies(product) <= companies(customer)) return [...edits];
  return edits.map((e) => (e.role === "customer" ? { ...e, role: "product" } : e.role === "product" ? { ...e, role: "customer" } : e));
}

/** The model's reading of one table's unnamed columns, as role edits for `applySuggestions` to check. */
export async function suggestColumns(model: ModelClient, table: Table, roles: TableRoles): Promise<RoleEdit[]> {
  const columns = shapes(table, roles);
  const { object } = await model.generateObject({
    role: "extractor",
    schema: Answer,
    system: renderPrompt("columns", {}),
    prompt: `<columns>\n${data(columns)}\n</columns>`,
    maxRetries: 1,
  });
  const left = open(roles);
  const taken = new Set<number>();
  const edits: RoleEdit[] = [];
  for (const role of ASKED) {
    const i = object[role];
    const column = i === null || !columns.some((c) => c.i === i) || taken.has(i) ? undefined : table.columns[i];
    if (i === null || !column || !left.has(column.name) || column.distinct_count < 2) continue;
    if (role === "quantity" || role === "unit_price" ? !isNumeric(column.type as Parameters<typeof isNumeric>[0]) : !isText(column.type))
      continue;
    // A role that is already read is never given twice.
    if (roles.columns.some((c) => c.role === role || c.role === `${role}_id`)) continue;
    taken.add(i);
    edits.push({ table: table.table_id, column: column.name, role });
  }
  return whoAndWhat(table, edits);
}
