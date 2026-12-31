// Checks of single facts against the data (agent-and-verifier §7): V3 re-derives totals by another path, V5 finds the
// cited rows again.
import { type Catalog, compileMetricRows, type Grain, runMetric } from "@agentic-analytics/metrics";
import type { Fact, MetricDef } from "@agentic-analytics/schema";
import { fragment, ident, type Sql, sql, tableName, type Workspace } from "@agentic-analytics/store";
import type { CheckRow } from "./check-row.ts";
import { parseMeasured } from "./labels.ts";
import { type Recomputed, same } from "./recompute.ts";

/** A source id that names a table. */
const TABLE_ID = /^T\d+$/;

/** V3: a total measure of a sum/count (or ratio) metric, recomputed grouped by a dimension and summed in code. */
export async function rederive(
  ctx: { readonly ws: Workspace; readonly defs: readonly MetricDef[]; readonly catalog: Catalog; readonly grain: Grain },
  f: Fact,
): Promise<(Recomputed & { path: string }) | undefined> {
  const def = ctx.defs.find((d) => d.id === f.metric_id);
  const period = new RegExp(`^${f.metric_id}_(.+)$`).exec(f.label)?.[1];
  if (!def || !period) return undefined; // member facts carry a filter in their label: only totals are re-derived
  const q = { from: period, to: period, grain: ctx.grain };
  const grouped = async (d: MetricDef): Promise<number | undefined> => {
    const dim = d.dimensions?.[0];
    if (!dim || !(d.type === "sum" || d.type === "count")) return undefined;
    const rows = await runMetric(ctx.ws, d.id, ctx.defs, ctx.catalog, { ...q, groupBy: [dim] });
    return rows.reduce((a, r) => a + Number(r.value ?? 0), 0);
  };
  if (def.type === "sum" || def.type === "count") {
    const v = await grouped(def);
    if (v === undefined) return undefined;
    return { fact: f.id, stored: f.value, computed: v, ok: same(f.value, v), how: "V3", path: `Σ of ${def.id} by ${def.dimensions?.[0]}` };
  }
  if (def.type === "ratio") {
    const term = (t: unknown) =>
      t && typeof t === "object" && "metric" in t ? ctx.defs.find((d) => d.id === (t as { metric: string }).metric) : undefined;
    const num = term(def.numerator);
    const den = term(def.denominator);
    if (!num || !den) return undefined;
    const [n, d] = [await grouped(num), await grouped(den)];
    if (n === undefined || d === undefined || d === 0) return undefined;
    const v = (n / d) * (def.unit === "percent" ? 100 : 1);
    return { fact: f.id, stored: f.value, computed: v, ok: same(f.value, v), how: "V3", path: `Σ ${num.id} ÷ Σ ${den.id} by dimension` };
  }
  return undefined;
}

/**
 * V5 for facts: the cited rows are rows the fact's metric actually reads for its period (and member), found again
 * with the metric's own row query. Facts whose label can't be re-derived (helper metrics, "(other)") fall back to
 * checking that the rows exist in the cited table.
 */
export async function checkFactRows(
  ws: Workspace,
  facts: readonly Fact[],
  defs: readonly MetricDef[] = [],
  catalog?: Catalog,
  grain: Grain = "month",
): Promise<CheckRow[]> {
  const cited = facts.flatMap((f) => {
    const citations = f.citations.filter((c) => c.rows?.length);
    if (!citations.length) return [];
    const m = parseMeasured(f.label);
    const def = m ? defs.find((d) => d.id === m.metric) : undefined;
    const measured = m && def && m.where !== null ? { def, period: m.period, where: m.where } : undefined;
    return [{ f, citations, measured }];
  });

  // Every row set is read once: a metric's input rows for one period and member, which many facts share, and for the
  // facts without such a query, the cited rows that exist in each table.
  const sets = new Map<string, Set<number>>();
  const queries: { q: Sql; key: string }[] = [];
  const inputKey = (m: { def: MetricDef; period: string; where: string | undefined }, source: string) =>
    JSON.stringify([m.def.id, m.period, m.where, source]);
  // Only the rows the report cites are looked up: a total reads the whole table, and its facts cite a few dozen rows.
  const wantedOf = new Map<string, Set<number>>();
  for (const { citations, measured } of cited)
    for (const c of measured ? citations : []) {
      const key = inputKey(measured as NonNullable<typeof measured>, c.source_id);
      const rows = wantedOf.get(key) ?? new Set<number>();
      for (const r of c.rows ?? []) rows.add(r);
      wantedOf.set(key, rows);
    }
  const compiled = new Set<string>();
  const existing = new Map<string, Set<number>>();
  for (const { citations, measured } of cited) {
    if (measured && catalog) {
      const { def, period, where } = measured;
      const once = inputKey(measured, "");
      if (compiled.has(once)) continue;
      compiled.add(once);
      for (const q of compileMetricRows(def.id, defs, catalog, { period, grain, ...(where ? { where } : {}), limit: 10_000_000 })) {
        const key = inputKey(measured, catalog.get(q.table)?.id ?? q.table);
        // A table read from several files has a query per file, and a month is in one of them: only cited rows are asked for.
        const cited = wantedOf.get(key);
        if (!cited?.size) continue;
        const wanted = JSON.stringify([...cited]);
        queries.push({ q: sql`SELECT DISTINCT _row FROM (${fragment(q.rows)}) WHERE list_contains(${wanted}::INTEGER[], _row)`, key });
      }
    } else
      for (const c of citations.filter((x) => TABLE_ID.test(x.source_id))) {
        const rows = existing.get(c.source_id) ?? new Set<number>();
        for (const r of c.rows ?? []) rows.add(r);
        existing.set(c.source_id, rows);
      }
  }
  for (const [source, rows] of existing)
    queries.push({
      q: sql`SELECT DISTINCT _row FROM ${ident(tableName(source))} WHERE list_contains(${JSON.stringify([...rows])}::INTEGER[], _row)`,
      key: source,
    });
  await ws.each<{ _row: number }>(
    queries.map((x) => x.q),
    (rows, i) => {
      const key = queries[i]?.key ?? "";
      const set = sets.get(key) ?? new Set<number>();
      for (const r of rows) set.add(r._row);
      sets.set(key, set);
    },
  );

  const out: CheckRow[] = [];
  for (const { f, citations, measured } of cited)
    for (const c of citations) {
      const rows = c.rows ?? [];
      if (measured && catalog) {
        const set = sets.get(inputKey(measured, c.source_id));
        const stray = rows.filter((r) => !set?.has(r));
        const what = `${measured.def.id} for ${measured.period}`;
        out.push({
          check: "V5",
          passed: stray.length === 0,
          fact: f.id,
          detail: stray.length
            ? `rows ${stray.slice(0, 5).join(", ")} of ${c.source_id} are not read by ${what}`
            : `${rows.length} cited row(s) are inputs of ${what}`,
        });
      } else if (TABLE_ID.test(c.source_id)) {
        const ok = rows.every((r) => sets.get(c.source_id)?.has(r));
        out.push({
          check: "V5",
          passed: ok,
          fact: f.id,
          detail: ok ? `${rows.length} cited row(s) exist in ${c.source_id}` : `cited rows missing from ${c.source_id}`,
        });
      }
    }
  return out;
}
