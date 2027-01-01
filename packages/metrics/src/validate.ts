// Code validates every metric proposal (docs/specs/metric-layer.md §2.3). The model is never trusted to be
// right: each proposal is accepted (normalized, with defaults filled) or rejected with the reasons why.

import { type HeaderUnits, headerUnits } from "@agentic-analytics/profile";
import { MetricDef, type RatioTerm, screen } from "@agentic-analytics/schema";
import { type Catalog, type CatalogColumn, type CatalogTable, DATE_TYPES, DIMENSION_TYPES, NUMERIC_TYPES } from "./catalog.ts";
import { describeExpr, type Expr, exprColumns, filterColumns, MetricLangError, parseExpression, parseFilter } from "./lang.ts";

export interface Rejected {
  readonly id?: string;
  readonly proposal: unknown;
  readonly reasons: string[];
}

export interface Validation {
  readonly accepted: MetricDef[];
  readonly rejected: Rejected[];
  /** Defaults the validator had to assume (e.g. a currency), to carry into the report as assumptions. */
  readonly assumptions: { readonly metric: string; readonly text: string }[];
}

export interface ValidateOptions {
  /** ISO 4217 code for money columns with no detected currency; "XXX" (no currency) when absent. */
  readonly defaultCurrency?: string;
  /** Keep each definition's `status` (loading a saved metrics file); otherwise every proposal is `assumed`. */
  readonly keepStatus?: boolean;
}

const parseOr = <T>(fn: () => T, reasons: string[], what: string): T | undefined => {
  try {
    return fn();
  } catch (err) {
    reasons.push(`${what}: ${err instanceof MetricLangError ? err.message : String(err)}`);
    return undefined;
  }
};

/** Checks a table-bound part (expression, filters, time column) and returns its expression AST. */
function checkTableTerm(
  table: CatalogTable | undefined,
  tableName: string,
  expression: string | undefined,
  filters: readonly string[] | undefined,
  needNumeric: boolean,
  reasons: string[],
  where: string,
): Expr | undefined {
  if (!table) {
    reasons.push(`${where}table "${tableName}" does not exist`);
    return undefined;
  }
  let expr: Expr | undefined;
  if (expression !== undefined) {
    expr = parseOr(() => parseExpression(expression), reasons, `${where}expression "${expression}"`);
    for (const c of expr ? exprColumns(expr) : []) {
      const col = table.columns.get(c);
      if (!col) reasons.push(`${where}column "${c}" does not exist in ${tableName}`);
      else if (needNumeric && !NUMERIC_TYPES.has(col.type))
        reasons.push(`${where}column "${c}" is ${col.type}, not a number, so it can't be summed or averaged`);
    }
  }
  for (const f of filters ?? []) {
    const ast = parseOr(() => parseFilter(f), reasons, `${where}filter "${f}"`);
    for (const c of ast ? filterColumns(ast) : [])
      if (!table.columns.has(c)) reasons.push(`${where}filter column "${c}" does not exist in ${tableName}`);
  }
  return expr;
}

/**
 * Table metrics first, then ratios (which may reference them), then derived metrics; a metric that references another
 * proposal always follows it, so a ratio over a derived metric (gross_margin_pct over gross_margin) is checked after it.
 * Ties keep the proposals' order.
 */
interface Shape {
  id?: unknown;
  type?: unknown;
  numerator?: { metric?: unknown };
  denominator?: { metric?: unknown };
  expression?: unknown;
}

/** The other metrics a proposal references: a ratio's numerator and denominator, a derived metric's expression. */
function refs(s: Shape): string[] {
  const ids = [s.numerator?.metric, s.denominator?.metric].filter((m): m is string => typeof m === "string");
  if (s.type === "derived" && typeof s.expression === "string") {
    try {
      ids.push(...exprColumns(parseExpression(s.expression)));
    } catch {
      // An expression that doesn't parse is refused by the semantic check with its reason.
    }
  }
  return ids;
}

function validationOrder(proposals: readonly unknown[]): { p: unknown; i: number }[] {
  const shape = proposals.map((p) => (typeof p === "object" && p !== null ? (p as Shape) : {}));
  const byId = new Map(shape.flatMap((s, i) => (typeof s.id === "string" ? [[s.id, i] as const] : [])));
  const depth = new Map<number, number>();
  const visit = (i: number, path: ReadonlySet<number>): number => {
    const known = depth.get(i);
    if (known !== undefined) return known;
    const s = shape[i] as Shape;
    let d = s.type === "derived" ? 2 : s.type === "ratio" ? 1 : 0;
    for (const r of refs(s)) {
      const dep = byId.get(r);
      // A cycle is refused by the semantic check; here it only must not loop.
      if (dep !== undefined && dep !== i && !path.has(dep)) d = Math.max(d, 1 + visit(dep, new Set([...path, i])));
    }
    depth.set(i, d);
    return d;
  };
  return proposals.map((p, i) => ({ p, i, d: visit(i, new Set()) })).sort((a, b) => a.d - b.d || a.i - b.i);
}

export function validateMetrics(proposals: readonly unknown[], catalog: Catalog, options: ValidateOptions = {}): Validation {
  const accepted: MetricDef[] = [];
  const rejected: Rejected[] = [];
  const assumptions: Validation["assumptions"] = [];
  const seen = new Set<string>();

  const ordered = validationOrder(proposals);

  for (const { p } of ordered) {
    const reasons: string[] = [];
    const raw =
      typeof p === "object" && p !== null
        ? {
            ...(p as Record<string, unknown>),
            status: options.keepStatus && (p as { status?: unknown }).status === "confirmed" ? "confirmed" : "assumed",
          }
        : p;
    const id = typeof (raw as { id?: unknown })?.id === "string" ? ((raw as { id: string }).id as string) : undefined;
    let def: MetricDef | undefined;
    // Currency: fill from the column or the job default before the schema's "currency metrics need a currency" rule.
    const filled = fillCurrency(raw, catalog, accepted, options, assumptions);
    const parsed = MetricDef.safeParse(filled);
    if (!parsed.success) {
      reasons.push(...parsed.error.issues.map((i) => `${i.path.join(".") || "metric"}: ${i.message}`));
    } else {
      def = parsed.data;
      if (seen.has(def.id)) reasons.push(`id "${def.id}" is used by another metric`);
      reasons.push(...checkSemantics(def, catalog, accepted));
      // A definition names things the planner reads (its id, label and dimensions reach every prompt): one that
      // addresses a model is refused, and the reason doesn't repeat its text (security §3).
      if ([def.id, def.label, ...(def.dimensions ?? [])].some((t) => screen(t)))
        reasons.push("its id, label or a dimension reads as instructions to a model");
    }
    if (def && !reasons.length) {
      const table = def.table ? catalog.get(def.table) : undefined;
      const time = def.time_column ?? table?.dateColumn;
      accepted.push({ ...def, ...(time && def.type !== "ratio" && def.type !== "derived" ? { time_column: time } : {}) });
      seen.add(def.id);
    } else {
      rejected.push({ ...(id ? { id } : {}), proposal: p, reasons });
      assumptions.splice(0, assumptions.length, ...assumptions.filter((a) => a.metric !== id));
    }
  }
  return { accepted, rejected, assumptions };
}

/** The catalog columns a proposal's expression(s) read: its own, or its numerator's (a money-per-unit ratio). */
function sourceColumns(r: { table?: string; expression?: string; numerator?: unknown }, catalog: Catalog): CatalogColumn[] {
  const num = r.numerator as { table?: unknown; expression?: unknown } | undefined;
  const table = r.table ?? (typeof num?.table === "string" ? num.table : undefined);
  const expression = r.expression ?? (typeof num?.expression === "string" ? num.expression : undefined);
  if (!table || !expression) return [];
  try {
    return exprColumns(parseExpression(expression)).flatMap((c) => catalog.get(table)?.columns.get(c) ?? []);
  } catch {
    return [];
  }
}

/** The one value all the columns that state one agree on (header words, ingestion-and-profiling §6); none when they differ. */
function agreed<T extends string>(values: readonly (T | undefined)[]): T | undefined {
  const found = new Set(values.filter((v): v is T => v !== undefined));
  return found.size === 1 ? [...found][0] : undefined;
}

/** The units a column's header states: its label as written in the file, else its normalized name. */
function headerUnitsOf(c: CatalogColumn): HeaderUnits {
  const fromLabel = headerUnits(c.label);
  return fromLabel.scale || fromLabel.currency ? fromLabel : headerUnits(c.name);
}

/**
 * The scale of a metric built on other metrics (a derived `revenue - cost`, a ratio over a money numerator): the one all
 * the money metrics it references share. Mixed scales (or a plain one beside a scaled one) state none.
 */
function referencedScale(r: Shape, accepted: readonly MetricDef[]): MetricDef["scale"] {
  const money = refs(r).flatMap((id) => accepted.filter((m) => m.id === id && m.unit === "currency"));
  const scales = new Set(money.map((m) => m.scale));
  return money.length && scales.size === 1 ? [...scales][0] : undefined;
}

function withoutScale(raw: object): object {
  const { scale: _scale, ...rest } = raw as { scale?: unknown };
  return rest;
}

function fillCurrency(
  raw: unknown,
  catalog: Catalog,
  accepted: readonly MetricDef[],
  options: ValidateOptions,
  assumptions: Validation["assumptions"],
): unknown {
  if (typeof raw !== "object" || raw === null) return raw;
  const r = raw as {
    id?: string;
    unit?: string;
    currency?: string;
    scale?: string;
    table?: string;
    expression?: string;
    numerator?: unknown;
  };
  // Percentages, counts and ratios have no scale (metric-layer §2.3 4a).
  if (r.unit !== "currency") return withoutScale(raw);
  const cols = sourceColumns(r, catalog);
  // The scale is read by code from the header words (or the money metrics this one is built on); a model draft's own
  // `scale` is never trusted, since a wrong one misstates every value by a power of a thousand. Only the owner's saved or
  // confirmed file (keepStatus) states it, and there an absent scale stays absent, so a wrong header reading can be cleared.
  const scale = options.keepStatus
    ? r.scale
    : cols.length
      ? agreed(cols.map((c) => headerUnitsOf(c).scale))
      : referencedScale(raw as Shape, accepted);
  const withScale = scale ? { ...withoutScale(raw), scale } : withoutScale(raw);
  // The model's own `currency` is not evidence either: only the file, or the owner's saved or confirmed definition, says one.
  if (r.currency && options.keepStatus) return withScale;
  // A currency marked in the column, then one the header names, then the job default.
  const marked = cols.map((c) => c.currency).find(Boolean);
  const fromHeader = marked ? undefined : agreed(cols.map((c) => headerUnitsOf(c).currency));
  const detected = marked ?? fromHeader;
  const currency = detected ?? options.defaultCurrency ?? "XXX";
  if (fromHeader && options.defaultCurrency && fromHeader !== options.defaultCurrency) {
    assumptions.push({
      metric: r.id ?? "",
      text: `Amounts in ${r.id} are taken to be in ${fromHeader}, as the column header states, not in the job's ${options.defaultCurrency}.`,
    });
  }
  if (!detected) {
    assumptions.push({
      metric: r.id ?? "",
      text: options.defaultCurrency
        ? `Amounts in ${r.id} are taken to be in ${currency} (no currency marked in the data).`
        : `The currency of ${r.id} is unknown (no currency marked in the data); amounts are shown without one.`,
    });
  }
  return { ...withScale, currency };
}

function checkSemantics(def: MetricDef, catalog: Catalog, accepted: readonly MetricDef[]): string[] {
  const reasons: string[] = [];
  const byId = new Map(accepted.map((m) => [m.id, m]));

  if (def.type === "ratio") {
    for (const [side, t] of [
      ["numerator", def.numerator],
      ["denominator", def.denominator],
    ] as const) {
      if (!t) continue;
      if ("metric" in t) {
        if (!byId.has(t.metric)) reasons.push(`${side} metric "${t.metric}" is not a valid metric in this set`);
      } else {
        const table = catalog.get(t.table);
        checkTableTerm(table, t.table, t.expression, t.filters, true, reasons, `${side}: `);
        if (table && !table.dateColumn) reasons.push(`${side}: table "${t.table}" has no date column, so it can't be measured per period`);
      }
    }
    if (!reasons.length) {
      const same = selfRatio(def.numerator, def.denominator, byId, catalog);
      if (same) reasons.push(`ratio "${def.id}" divides "${same}" by itself (always 1)`);
    }
    // Money per unit (average order value: revenue ÷ orders) is a currency ratio; the schema then requires its ISO code.
    if (def.unit !== "percent" && def.unit !== "ratio" && def.unit !== "currency")
      reasons.push(`a ratio's unit must be percent, ratio or currency, not ${def.unit}`);
    return reasons;
  }

  if (def.type === "derived") {
    const expr = parseOr(() => parseExpression(def.expression ?? ""), reasons, `expression "${def.expression}"`);
    for (const ref of expr ? exprColumns(expr) : []) {
      if (ref === def.id) reasons.push("a derived metric can't reference itself");
      else if (!byId.has(ref))
        reasons.push(`derived metric references "${ref}", which is not a valid metric in this set (or comes later: no cycles)`);
    }
    // "revenue / revenue" is always 1, like a ratio of a metric to itself (M13h).
    if (expr?.k === "bin" && expr.op === "/" && JSON.stringify(expr.left) === JSON.stringify(expr.right))
      reasons.push(`derived metric "${def.id}" divides "${describeExpr(expr.left)}" by itself (always 1)`);
    return reasons;
  }

  const table = def.table ? catalog.get(def.table) : undefined;
  const needNumeric = def.type === "sum" || def.type === "avg";
  checkTableTerm(table, def.table ?? "", def.expression, def.filters, needNumeric, reasons, "");
  if (!table) return reasons;
  if (def.cohort && def.expression && !/^[a-z][a-z0-9_]*$/.test(def.expression.trim()))
    reasons.push("a cohort counts one column: its expression must be a column name");
  if ((def.type === "sum" || def.type === "count" || def.type === "count_distinct") && def.unit === "percent") {
    reasons.push(`a ${def.type} of values can't be a percentage; use avg or a ratio`);
  }
  if ((def.type === "sum" || def.type === "avg") && def.expression && def.unit !== "currency") {
    const cols = parseOr(() => exprColumns(parseExpression(def.expression ?? "")), [], "") ?? [];
    if (cols.some((c) => table.columns.get(c)?.type === "currency"))
      reasons.push(`a ${def.type} of a money column must have unit currency, not ${def.unit}`);
  }
  if ((def.type === "count" || def.type === "count_distinct") && def.unit !== "count")
    reasons.push(`a ${def.type} metric's unit must be count, not ${def.unit}`);
  const time = def.time_column ?? table.dateColumn;
  if (!time) reasons.push(`table "${table.name}" has no date column, so the metric can't be measured per period`);
  else {
    const col = table.columns.get(time);
    if (!col) reasons.push(`time_column "${time}" does not exist in ${table.name}`);
    else if (!DATE_TYPES.has(col.type)) reasons.push(`time_column "${time}" is ${col.type}, not a date`);
  }
  for (const d of def.dimensions ?? []) {
    const col = table.columns.get(d);
    if (!col) reasons.push(`dimension "${d}" does not exist in ${table.name}`);
    else if (!DIMENSION_TYPES.has(col.type))
      reasons.push(`dimension "${d}" is ${col.type}; dimensions must be categories, labels, ids or dates`);
  }
  return reasons;
}

/** The AST of a filter or expression as text, so spacing and redundant parentheses don't make two terms differ. */
export const canonical = (text: string, parse: (t: string) => unknown): string => {
  try {
    return JSON.stringify(parse(text));
  } catch {
    return text.trim();
  }
};

/**
 * What a ratio term sums, as a comparable key: a referenced metric is resolved to its table term when it is a plain
 * sum over its table's date column (exactly what a table term compiles to), so `{table, expression, filters}` equal to
 * `{metric: revenue}` is caught too.
 */
export function termKey(t: RatioTerm, byId: ReadonlyMap<string, MetricDef>, catalog: Catalog): string {
  let table: string;
  let expression: string;
  let filters: readonly string[];
  if ("metric" in t) {
    const m = byId.get(t.metric);
    const plainSum =
      m?.type === "sum" &&
      m.table &&
      m.expression &&
      (m.time_column ?? catalog.get(m.table)?.dateColumn) === catalog.get(m.table)?.dateColumn;
    if (!m || !plainSum || !m.table || !m.expression) return `metric:${t.metric}`;
    table = m.table;
    expression = m.expression;
    filters = m.filters ?? [];
  } else {
    table = t.table;
    expression = t.expression;
    filters = t.filters ?? [];
  }
  const f = [...new Set(filters.map((x) => canonical(x, parseFilter)))].sort();
  return JSON.stringify([table, canonical(expression, parseExpression), f]);
}

/**
 * A ratio whose numerator and denominator are the same quantity is always 1 (or unknown): a drafting mistake, never a
 * metric (construction_supplier-v1, M13h). Returns how to name that quantity, or undefined when the sides differ.
 */
function selfRatio(
  n: RatioTerm | undefined,
  d: RatioTerm | undefined,
  byId: ReadonlyMap<string, MetricDef>,
  catalog: Catalog,
): string | undefined {
  if (!n || !d || termKey(n, byId, catalog) !== termKey(d, byId, catalog)) return undefined;
  const side = "metric" in n ? n : "metric" in d ? d : undefined;
  if (side) return side.metric;
  const t = n as Exclude<RatioTerm, { metric: string }>;
  const where = t.filters?.length ? ` where ${t.filters.map((f) => f.trim()).join(" and ")}` : "";
  return `sum(${t.expression}) of ${t.table}${where}`;
}
