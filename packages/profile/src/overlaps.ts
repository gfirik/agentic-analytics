// The same days in two files (ingestion spec §7a): a copy saved again, two exports that overlap, or a corrected file next
// to the old one. The rows themselves say which: the same sales are counted once, and only two versions that differ need
// a person.
import type { VersionChoice } from "@agentic-analytics/schema";
import type { NormalizedRow, NormalizedValue } from "@agentic-analytics/store";
import { ID_HEADER } from "./normalize.ts";
import type { Candidate } from "./same-columns.ts";

/** Days (or months, in a file with no dates) of a table that are not read from it, both ends included. */
export interface Skip {
  readonly table_id: string;
  /** The file that has these sales too. */
  readonly in: string;
  readonly from: string;
  readonly to: string;
  /** Not the same sales: a person chose the other file. */
  readonly chosen?: true;
}

/** Two files that tell different sales for the same days, one likely a newer version of the other. */
export interface Versions {
  readonly from: string;
  readonly to: string;
  /** Rows and amount of each within those days. */
  readonly files: readonly { readonly table_id: string; readonly rows: number; readonly total?: number }[];
}

export interface Overlaps {
  readonly skips: readonly Skip[];
  readonly versions: readonly Versions[];
  /** Days in two files whose sales have little in common: two branches, or something else. */
  readonly unlike: boolean;
}

/** Fewer equal rows than this could be chance. */
const MIN_SAME = 3;
/** From this share of equal rows on, two files are versions of one. */
const VERSION_SHARE = 0.5;

interface Part {
  readonly id: string;
  readonly rows: { readonly day: string; readonly key: string; readonly amount: number | undefined }[];
}

const cell = (v: NormalizedValue | undefined): string =>
  typeof v === "number" ? String(Number(v.toPrecision(12))) : typeof v === "string" ? v.trim().toLowerCase() : String(v ?? "");

function partOf(c: Candidate, shared: readonly string[], amount: string | undefined): Part {
  const at = (name: string) => c.table.columns.findIndex((x) => x.name === name);
  const [date, money] = [c.profile.date_column ? at(c.profile.date_column) : -1, amount ? at(amount) : -1];
  const cols = shared.map(at);
  const day = (r: NormalizedRow) =>
    date >= 0 ? (typeof r.values[date] === "string" ? (r.values[date] as string).slice(0, 10) : undefined) : r.period;
  return {
    id: c.table.id,
    rows: c.table.rows.flatMap((r) => {
      const d = r.is_total ? undefined : day(r);
      const v = r.values[money];
      return d ? [{ day: d, key: cols.map((i) => cell(r.values[i])).join("\u0000"), amount: typeof v === "number" ? v : undefined }] : [];
    }),
  };
}

const within = (p: Part, from: string, to: string) => p.rows.filter((r) => r.day >= from && r.day <= to);

function common(a: Part["rows"], b: Part["rows"]): number {
  const left = new Map<string, number>();
  for (const r of a) left.set(r.key, (left.get(r.key) ?? 0) + 1);
  let n = 0;
  for (const r of b) {
    const k = left.get(r.key) ?? 0;
    if (k > 0) {
      n++;
      left.set(r.key, k - 1);
    }
  }
  return n;
}

/** `choices`: what a person answered where two versions differ. */
export function overlaps(members: readonly Candidate[], amount: string | undefined, choices: readonly VersionChoice[] = []): Overlaps {
  const columns = members.map((m) => new Map(m.table.columns.map((c) => [c.name, c.label])));
  // A running number is the row's place in its file, not part of the sale.
  const shared = [...(columns[0] ?? new Map<string, string>())].flatMap(([name, label]) =>
    columns.every((c) => c.has(name)) && !(ID_HEADER.test(label) && /^\s*(?:№|#|no\.?|n)\s*(?:п\/п)?\s*$/i.test(label)) ? [name] : [],
  );
  const parts = members.map((m) => partOf(m, shared, amount));
  const skips: Skip[] = [];
  const versions: Versions[] = [];
  let unlike = false;
  const skip = (from: string, to: string, out: Part, other: Part, chosen = false) => {
    skips.push({ table_id: out.id, in: other.id, from, to, ...(chosen ? { chosen: true } : {}) });
    // Left out once, a sale is not compared again with a third file.
    out.rows.splice(0, out.rows.length, ...out.rows.filter((r) => r.day < from || r.day > to));
  };
  for (const [i, a] of parts.entries())
    for (const b of parts.slice(i + 1)) {
      const days = (p: Part) => p.rows.map((r) => r.day).sort();
      const [da, db] = [days(a), days(b)];
      if (!da.length || !db.length) continue;
      const from = [da[0] as string, db[0] as string].sort()[1] as string;
      const to = [da.at(-1) as string, db.at(-1) as string].sort()[0] as string;
      if (from > to) continue;
      const [ra, rb] = [within(a, from, to), within(b, from, to)];
      if (!ra.length || !rb.length) continue;
      const same = common(ra, rb);
      if (same >= MIN_SAME && same === rb.length) skip(from, to, b, a);
      else if (same >= MIN_SAME && same === ra.length) skip(from, to, a, b);
      else if (same >= MIN_SAME && same >= Math.min(ra.length, rb.length) * VERSION_SHARE) {
        const answer = choices.find((c) => c.files.includes(a.id) && c.files.includes(b.id));
        const chosen = [a, b].filter((p) => answer?.use.includes(p.id));
        if (chosen.length === 1) {
          skip(from, to, chosen[0] === a ? b : a, chosen[0] as Part, true);
          continue;
        }
        // Both chosen: the person says these are different sales.
        if (chosen.length === 2) continue;
        const total = (rows: Part["rows"]) => {
          const v = rows.flatMap((r) => (r.amount === undefined ? [] : [r.amount]));
          return v.length ? { total: v.reduce((x, y) => x + y, 0) } : {};
        };
        versions.push({
          from,
          to,
          files: [
            { table_id: a.id, rows: ra.length, ...total(ra) },
            { table_id: b.id, rows: rb.length, ...total(rb) },
          ],
        });
      } else unlike = true;
    }
  return { skips, versions, unlike };
}
