// The same days in two files (ingestion spec §7a): a copy saved again, two exports that overlap, or a corrected file next
// to the old one. The rows themselves say which: the same sales are counted once, and only two versions that differ need
// a person.
import type { VersionChoice } from "@agentic-analytics/schema";
import type { NormalizedRow, NormalizedValue } from "@agentic-analytics/store";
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

interface Row {
  readonly day: string;
  readonly row: NormalizedRow;
  readonly amount: number | undefined;
}

interface Part {
  readonly id: string;
  rows: readonly Row[];
  /** Its different days, in order. */
  days: readonly string[];
  /** The whole sale as one text, to find it again in another file. */
  readonly key: (r: NormalizedRow) => string;
}

const daysOf = (rows: readonly Row[]): string[] => [...new Set(rows.map((r) => r.day))].sort();

const cell = (v: NormalizedValue | undefined): string =>
  typeof v === "number" ? String(Number(v.toPrecision(12))) : typeof v === "string" ? v.trim().toLowerCase() : String(v ?? "");

function partOf(c: Candidate, shared: readonly string[], amount: string | undefined): Part {
  const at = (name: string) => c.table.columns.findIndex((x) => x.name === name);
  const [date, money] = [c.profile.date_column ? at(c.profile.date_column) : -1, amount ? at(amount) : -1];
  const cols = shared.map(at);
  const day = (r: NormalizedRow) =>
    date >= 0 ? (typeof r.values[date] === "string" ? (r.values[date] as string).slice(0, 10) : undefined) : r.period;
  const rows = c.table.rows.flatMap((r): Row[] => {
    const d = r.is_total ? undefined : day(r);
    const v = r.values[money];
    return d ? [{ day: d, row: r, amount: typeof v === "number" ? v : undefined }] : [];
  });
  return { id: c.table.id, rows, days: daysOf(rows), key: (r) => cols.map((i) => cell(r.values[i])).join("\u0000") };
}

const within = (p: Part, from: string, to: string) => p.rows.filter((r) => r.day >= from && r.day <= to);

/** How many sales of the one are in the other, each counted once. */
function common(a: readonly string[], b: readonly string[]): number {
  const left = new Map<string, number>();
  for (const key of a) left.set(key, (left.get(key) ?? 0) + 1);
  let n = 0;
  for (const key of b) {
    const k = left.get(key) ?? 0;
    if (k > 0) {
      n++;
      left.set(key, k - 1);
    }
  }
  return n;
}

/** A column that only counts the file's rows (1, 2, 3 …): the row's place in its file, not part of the sale. */
function countsRows(c: Candidate, name: string): boolean {
  const i = c.table.columns.findIndex((x) => x.name === name);
  let n = 0;
  for (const r of c.table.rows) if (!r.is_total && Number(r.values[i]) !== ++n) return false;
  return n > 0;
}

/**
 * How two files compare on the days both cover. `copy`: the same sales, so one of them is left out there. `versions`: some
 * sales differ, so a person must say which is right. `other`: little in common.
 *
 * A file may start or stop in the middle of a day, so on the window's first and last day the file that starts or ends
 * there may have fewer sales. Anywhere else a sale that only one of them has was removed, added or changed by someone.
 */
function compare(a: Part, b: Part, from: string, to: string): { is: "copy" | "versions" | "other"; readonly out?: Part } {
  const [ra, rb] = [within(a, from, to), within(b, from, to)];
  const same = common(
    ra.map((r) => a.key(r.row)),
    rb.map((r) => b.key(r.row)),
  );
  const fewer = Math.min(ra.length, rb.length);
  if (same < MIN_SAME) return { is: "other" };
  if (same === ra.length && same === rb.length) return { is: "copy", out: b };
  if (same === fewer) {
    const [small, large] = ra.length < rb.length ? [a, b] : [b, a];
    const [smallDays, largeDays] = [small.days, large.days];
    // The day the smaller file starts or ends on, while the other goes on past it.
    const cut = (day: string) =>
      (day === from && smallDays[0] === from && (largeDays[0] as string) < from) ||
      (day === to && smallDays.at(-1) === to && (largeDays.at(-1) as string) > to);
    const [rs, rl] = small === a ? [ra, rb] : [rb, ra];
    const count = (rows: readonly Row[]) => rows.reduce((m, r) => m.set(r.day, (m.get(r.day) ?? 0) + 1), new Map<string, number>());
    const [cs, cl] = [count(rs), count(rl)];
    const differ = [...cl].filter(([day, n]) => n !== cs.get(day)).map(([day]) => day);
    // Whole days in common say it is the same export; a few equal rows on one cut day could be two shops.
    if (differ.every(cut) && [...cl.keys()].some((day) => !differ.includes(day))) return { is: "copy", out: small };
  }
  return { is: same >= fewer * VERSION_SHARE ? "versions" : "other" };
}

/** `choices`: what a person answered where two versions differ. */
export function overlaps(members: readonly Candidate[], amount: string | undefined, choices: readonly VersionChoice[] = []): Overlaps {
  const columns = members.map((m) => new Set(m.table.columns.map((c) => c.name)));
  const shared = [...(columns[0] ?? [])].filter((name) => columns.every((c) => c.has(name)) && !members.every((m) => countsRows(m, name)));
  const parts = members.map((m) => partOf(m, shared, amount));
  const skips: Skip[] = [];
  const versions: Versions[] = [];
  let unlike = false;
  const skip = (from: string, to: string, out: Part, other: Part, chosen = false) => {
    skips.push({ table_id: out.id, in: other.id, from, to, ...(chosen ? { chosen: true } : {}) });
    // Left out once, a sale is not compared again with a third file.
    out.rows = out.rows.filter((r) => r.day < from || r.day > to);
    out.days = daysOf(out.rows);
  };
  for (const [i, a] of parts.entries())
    for (const b of parts.slice(i + 1)) {
      const [da, db] = [a.days, b.days];
      if (!da.length || !db.length) continue;
      const [starts, ends] = [[da[0] as string, db[0] as string].sort(), [da.at(-1) as string, db.at(-1) as string].sort()] as [
        string[],
        string[],
      ];
      let [from, to] = [starts[1] as string, ends[0] as string];
      if (from > to || !within(a, from, to).length || !within(b, from, to).length) continue;
      const found = compare(a, b, from, to);
      // The same month twice, one without its first or last days: an earlier export, or sales someone took out. Only a person knows.
      const inside = starts[0] !== starts[1] || ends[0] !== ends[1] ? [da, db].some((d) => d[0] === from && d.at(-1) === to) : false;
      if (found.is === "copy" && inside && months(da) === months(db)) found.is = "versions";
      if (found.is === "copy" && found.out) {
        skip(from, to, found.out, found.out === a ? b : a);
        continue;
      }
      if (found.is === "other") {
        unlike = true;
        continue;
      }
      // Two versions of the same months: the choice is about all of them, also a last day that only one still has.
      if (months(da) === months(db)) [from, to] = [starts[0] as string, ends[1] as string];
      const use = choices.find((c) => c.files.includes(a.id) && c.files.includes(b.id))?.use;
      if (use) {
        // Both chosen: the person says these are different sales.
        if (use.length === 1) skip(from, to, use[0] === a.id ? b : a, use[0] === a.id ? a : b, true);
        continue;
      }
      const told = (p: Part) => {
        const rows = within(p, from, to);
        const v = rows.flatMap((r) => (r.amount === undefined ? [] : [r.amount]));
        return { table_id: p.id, rows: rows.length, ...(v.length ? { total: v.reduce((x, y) => x + y, 0) } : {}) };
      };
      versions.push({ from, to, files: [told(a), told(b)] });
    }
  return { skips, versions, unlike };
}

const months = (sorted: readonly string[]): string => [...new Set(sorted.map((d) => d.slice(0, 7)))].join();
