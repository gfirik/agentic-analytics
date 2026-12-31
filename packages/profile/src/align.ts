// Small differences between files that a person would read past (ingestion spec §7b), settled before anything is loaded:
// one column whose header changed from one month to the next, and one customer written in several ways. Only what the
// values themselves prove; everything else stays as the files have it. What was done is said in the report.
import type { NormalizedColumn, NormalizedTable, NormalizedValue } from "@agentic-analytics/store";
import { type EntityKind, entityKind, LEGAL } from "./entities.ts";
import { PLAN_WORD } from "./roles/kinds.ts";
import { isAmountType, isWordType, nameHit, WEIGHTS } from "./roles/score.ts";
import { fileRole } from "./same-columns.ts";

/** A header read as the one its place in the other files has. */
export interface RenamedColumn {
  readonly table_id: string;
  readonly from: string;
  readonly to: string;
}

/** One name written in several ways, counted as one. */
export interface MergedName {
  readonly kind: EntityKind;
  readonly name: string;
  readonly spellings: readonly string[];
}

/** What a cell holds in the file, where the engine reads another spelling. */
export interface WrittenCell {
  readonly table_id: string;
  readonly row: number;
  readonly column: string;
  readonly written: string;
}

/** Rows a pair of columns is judged by, and the share of them that must agree. */
const MIN_ROWS = 3;
const MIN_SHARE = 0.95;
/** Share of a file's names that the other files know, for two word columns to be the same one. */
const MIN_KNOWN = 0.5;

const values = (t: NormalizedTable, i: number): NormalizedValue[] => t.rows.filter((r) => !r.is_total).map((r) => r.values[i] ?? null);

/** Number columns tried as a price or a quantity: every pair of them is, on every row. */
const MAX_FACTORS = 12;

/** Whether column `i` is the product of two other number columns on nearly every row. Returns their names. */
function productOf(t: NormalizedTable, i: number): string | undefined {
  const numbers = t.columns.flatMap((c, k) => (k !== i && isAmountType(c.type) ? [k] : [])).slice(0, MAX_FACTORS);
  const rows = t.rows.filter((r) => !r.is_total && typeof r.values[i] === "number");
  if (rows.length < MIN_ROWS) return undefined;
  for (const [n, a] of numbers.entries())
    for (const b of numbers.slice(n + 1)) {
      const fits = rows.filter((r) => {
        const [x, y, v] = [r.values[a], r.values[b], r.values[i]];
        return (
          typeof x === "number" && typeof y === "number" && Math.abs(x * y - (v as number)) <= Math.max(0.01, Math.abs(v as number) * 0.005)
        );
      }).length;
      if (fits >= rows.length * MIN_SHARE) return [t.columns[a]?.name, t.columns[b]?.name].sort().join(" × ");
    }
  return undefined;
}

/** Words that make a column another figure or another day than the sale's. */
const ANOTHER: readonly RegExp[] = [
  PLAN_WORD,
  /refund|return|возврат|qaytar/iu,
  /discount|скидк|chegirma/iu,
  /(?<!\p{L})(?:vat|tax|qqs)(?!\p{L})|ндс|налог/iu,
  /(?<!\p{L})costs?(?!\p{L})|purchase|себестоимост|закуп|tannarx/iu,
  /profit|margin|прибыл|марж|foyda/iu,
  /debt|balance|долг|остат|qarz/iu,
  /paid|payment|оплат|плат[её]ж|to.?lov/iu,
  /due|deliver|ship|срок|достав|отгруз/iu,
];
const PLAIN_DATE = /^\s*(?:date|дата|sana|day|день|kun)\s*$/iu;

function sameColumn(a: NormalizedTable, b: NormalizedTable, i: number): boolean {
  const [x, y] = [a.columns[i], b.columns[i]] as [NormalizedColumn, NormalizedColumn];
  // "Plan" or "Returns" where the others have the sales is another figure, however well it multiplies.
  if (ANOTHER.some((w) => w.test(x.label) !== w.test(y.label))) return false;
  if ((x.currency ?? y.currency) !== (y.currency ?? x.currency)) return false;
  if (isAmountType(x.type) && isAmountType(y.type)) {
    const made = productOf(a, i);
    return made !== undefined && made === productOf(b, i);
  }
  if (isWordType(x.type) && isWordType(y.type)) {
    const [known, own] = [new Set(values(a, i)), new Set(values(b, i).filter((v) => v !== null))];
    return own.size > 0 && [...own].filter((v) => known.has(v)).length >= own.size * MIN_KNOWN;
  }
  // Nothing in two dates says they are the same one: only "Date" next to "Sale date" does.
  return x.type === "date" && y.type === "date" && [x, y].some((c) => PLAIN_DATE.test(c.label));
}

/** What a sale is made of, each with the words every language has for it. */
const PARTS = ["transaction_date", "customer", "product", "quantity", "unit_price", "amount"] as const;
const FAMILIES: readonly ((type: string) => boolean)[] = [isAmountType, isWordType, (t) => t === "date" || t === "datetime"];

/** The part a whole header names ("Дата", "Total"), when it names just one. */
function partNamed(c: NormalizedColumn): string | undefined {
  const named = PARTS.filter((role) => (nameHit(role, c)?.weight ?? 0) >= WEIGHTS.nameExact);
  return named.length === 1 ? named[0] : undefined;
}

/**
 * The same list with its headers in another language or other words ("Дата, Контрагент, Сумма" beside "Date, Customer,
 * Total"): every column that differs is a part of the sale that the header names, and is that part in both files.
 * Returns the model's name for each such column.
 */
function translated(model: NormalizedTable, t: NormalizedTable): Map<number, NormalizedColumn> | undefined {
  const [ours, theirs] = [new Set(t.columns.map((c) => c.name)), new Set(model.columns.map((c) => c.name))];
  const out = new Map<number, NormalizedColumn>();
  for (const [i, c] of t.columns.entries()) {
    if (theirs.has(c.name)) continue;
    const part = partNamed(c);
    const same = part ? model.columns.filter((m) => !ours.has(m.name) && partNamed(m) === part) : [];
    const [as] = same;
    if (!as || same.length > 1 || [...out.values()].includes(as)) return undefined;
    if (!FAMILIES.some((is) => is(as.type) && is(c.type)) || ANOTHER.some((w) => w.test(as.label) !== w.test(c.label))) return undefined;
    if (as.currency && c.currency && as.currency !== c.currency) return undefined;
    out.set(i, as);
  }
  return out.size ? out : undefined;
}

/**
 * Files whose columns are the same but for a header or two ("Total" is "Amount" in May): the column takes the name most of
 * the files give it. Only when it stands in the same place, between the same columns, and its values say it is the same.
 */
export function alignHeaders(
  tables: readonly NormalizedTable[],
  fileName: (id: string) => string,
): { tables: NormalizedTable[]; renamed: RenamedColumn[] } {
  const signature = (t: NormalizedTable) => t.columns.map((c) => c.name).join("\n");
  const count = new Map<string, number>();
  for (const t of tables) count.set(signature(t), (count.get(signature(t)) ?? 0) + 1);
  // The header most files have; between equals, the first file's.
  const models = [...tables].sort((a, b) => (count.get(signature(b)) ?? 0) - (count.get(signature(a)) ?? 0));
  const renamed: RenamedColumn[] = [];
  const says = (t: NormalizedTable) => fileRole([fileName(t.file_id), t.sheet ?? ""]);
  const out = tables.map((t) => {
    for (const model of models) {
      if (signature(model) === signature(t)) return t;
      if (model.columns.length !== t.columns.length || says(model) !== says(t)) continue;
      const differ = t.columns.flatMap((c, i) => (c.name === model.columns[i]?.name ? [] : [i]));
      const names = new Set(t.columns.map((c) => c.name));
      // At most a third of the columns, and never two that changed places.
      const placed =
        differ.length <= t.columns.length / 3 &&
        !differ.some((i) => names.has(model.columns[i]?.name ?? "")) &&
        differ.every((i) => sameColumn(model, t, i));
      const as = placed ? new Map(differ.map((i) => [i, model.columns[i] as NormalizedColumn])) : translated(model, t);
      if (!as) continue;
      for (const [i, c] of as) renamed.push({ table_id: t.id, from: t.columns[i]?.label ?? "", to: c.label });
      return { ...t, columns: t.columns.map((c, i) => ({ ...c, name: as.get(i)?.name ?? c.name })) };
    }
    return t;
  });
  return { tables: out, renamed };
}

/** Longer text is no name. */
const MAX_NAME = 300;

/** A name without what people write differently: letter case, spaces, quotation marks, dots and commas, and its legal form apart. */
function spelling(raw: string, kind: EntityKind): { base: string; form: string } {
  if (raw.length > MAX_NAME) return { base: raw, form: "" };
  const words = raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[«»"'’‘`“”„]/g, kind === "product" ? "" : " ")
    .replace(/[.,]+(?=\s|$)/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (kind === "product") return { base: words.join(" "), form: "" };
  const legal = (w: string) => LEGAL_WRITTEN.has(w);
  const rest = words.filter((w) => !legal(w));
  return rest.length ? { base: rest.join(" "), form: words.filter(legal).sort().join(" ") } : { base: words.join(" "), form: "" };
}
/** Legal forms as written in Latin and in Cyrillic letters. */
const LEGAL_WRITTEN = new Set([...LEGAL, "ооо", "зао", "оао", "пао", "ао", "ип", "тоо", "чп", "мчж", "хк", "яттт", "yatt", "мчжт"]);

/**
 * One customer, supplier or product written in several ways ("BARAKA MARKET", "Baraka  Market", "Baraka Market LLC") takes
 * the spelling most rows have, in every file. A name that comes with two different legal forms may be two companies, so
 * those are left alone; so is anything that is only alike.
 */
export function mergeSpellings(tables: readonly NormalizedTable[]): {
  tables: NormalizedTable[];
  merged: MergedName[];
  written: WrittenCell[];
} {
  const counts = new Map<EntityKind, Map<string, number>>();
  const groups = new Map<string, { readonly raw: string; readonly form: string; readonly n: number }[]>();
  const kindOf = (c: NormalizedColumn) => (c.type === "category" || c.type === "text" ? entityKind(c.label) : undefined);
  for (const t of tables)
    for (const [i, c] of t.columns.entries()) {
      const kind = kindOf(c);
      if (!kind) continue;
      const names = counts.get(kind) ?? new Map<string, number>();
      counts.set(kind, names);
      for (const v of values(t, i)) if (typeof v === "string") names.set(v, (names.get(v) ?? 0) + 1);
    }
  for (const [kind, names] of counts)
    for (const [raw, n] of names) {
      const { base, form } = spelling(raw, kind);
      if (!base) continue;
      const group = groups.get(`${kind}\n${base}`) ?? [];
      groups.set(`${kind}\n${base}`, group);
      group.push({ raw, form, n });
    }
  const reads = new Map<string, string>();
  const merged: MergedName[] = [];
  for (const [key, group] of groups) {
    const uses = group.sort((a, b) => b.n - a.n || a.raw.localeCompare(b.raw));
    if (uses.length < 2) continue;
    const kind = key.slice(0, key.indexOf("\n")) as EntityKind;
    const forms = new Set(uses.map((u) => u.form).filter(Boolean));
    // Two legal forms: each is merged only with its own spellings.
    const sets = forms.size > 1 ? [...new Set(uses.map((u) => u.form))].map((f) => uses.filter((u) => u.form === f)) : [uses];
    for (const same of sets) {
      const [first, ...others] = same;
      if (!first || !others.length) continue;
      for (const o of others) reads.set(`${kind}\n${o.raw}`, first.raw);
      merged.push({ kind, name: first.raw, spellings: same.map((u) => u.raw) });
    }
  }
  if (!reads.size) return { tables: [...tables], merged: [], written: [] };
  const written: WrittenCell[] = [];
  const out = tables.map((t) => {
    const kinds = t.columns.map(kindOf);
    if (!kinds.some(Boolean)) return t;
    const rows = t.rows.map((r) => {
      let changed: NormalizedValue[] | undefined;
      for (const [i, kind] of kinds.entries()) {
        const v = r.values[i];
        const as = kind && typeof v === "string" ? reads.get(`${kind}\n${v}`) : undefined;
        if (as === undefined) continue;
        changed ??= [...r.values];
        changed[i] = as;
        written.push({ table_id: t.id, row: r.row, column: t.columns[i]?.name ?? "", written: v as string });
      }
      return changed ? { ...r, values: changed } : r;
    });
    return { ...t, rows };
  });
  return { tables: out, merged, written };
}
