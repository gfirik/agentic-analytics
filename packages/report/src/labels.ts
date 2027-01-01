// Fact labels in plain words. The engine's labels are made for the verifier ("contribution.v1 revenue 2026-04 by
// channel:delta:wholesale"); a reader sees what the number is. Display only: an unknown label is shown with its
// underscores as spaces, and the number panel always shows the exact one too.
import type { Fact } from "@agentic-analytics/schema";
import { formatPeriodLabel } from "./format.ts";

const PERIOD = String.raw`\d{4}(?:-(?:\d{2}(?:-\d{2})?|Q[1-4]|W\d{2}))?`;
const words = (s: string) => s.replace(/_/g, " ");

const CALC: Readonly<Record<string, string>> = {
  change: "Change in",
  change_pct: "Change in",
  yoy_change: "Change from a year earlier in",
  yoy_change_pct: "Change from a year earlier in",
};
const CELL: Readonly<Record<string, string>> = {
  vs_base: "Change in",
  vs_base_pct: "Change in",
  yoy: "Change from a year earlier in",
  yoy_pct: "Change from a year earlier in",
  mean: "Average",
  band: "Usual movement of",
};

/** Parts of the "who and what your sales rest on" section: `pareto.a_value.customer_ttm`, `top3_share.product_ttm`. */
const SHARE_OF: Readonly<Record<string, string>> = {
  "pareto.a": "that bring most of the sales",
  "pareto.b": "in the middle",
  "pareto.c": "that bring the least",
};
const last = (window: string) =>
  window === "ttm" ? "last twelve months" : window === "ttm_prev" ? "the twelve months before" : formatPeriodLabel(window);

const PARAM: Readonly<Record<string, string>> = { low: "low case", high: "high case", cost: "cost assumed" };

/** `metric` names a metric id the way the report does ("Refund rate"). */
export function plainLabel(f: Pick<Fact, "label">, metric: (id: string) => string): string {
  const l = f.label;
  const low = (id: string) => metric(id).replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());
  let m = new RegExp(`^([a-z][a-z0-9_]*)\\[([^=\\]]+)=(.*)\\]_(${PERIOD})$`).exec(l);
  if (m) return `${metric(m[1] ?? "")} for ${m[3]}, ${formatPeriodLabel(m[4] ?? "")}`;
  m = new RegExp(`^scorecard\\.([a-z][a-z0-9_]*)\\.([a-z_]+)_(${PERIOD})$`).exec(l);
  if (m && CELL[m[2] ?? ""]) return `${CELL[m[2] ?? ""]} ${low(m[1] ?? "")}, ${formatPeriodLabel(m[3] ?? "")}`;
  m = new RegExp(`^overview\\.(change|usual)\\.[^[]+\\[(.*)\\]_(${PERIOD})$`).exec(l);
  if (m)
    return m[1] === "usual"
      ? `What ${m[2]} usually buys, before ${formatPeriodLabel(m[3] ?? "")}`
      : `Change for ${m[2]}, ${formatPeriodLabel(m[3] ?? "")}`;
  if (/^overview\.file\./.test(l)) return "Added up from this file";
  m = new RegExp(`^overview\\.total\\.([a-z][a-z0-9_]*)_(${PERIOD})_(${PERIOD})$`).exec(l);
  if (m) return `${metric(m[1] ?? "")}, ${formatPeriodLabel(m[2] ?? "")} to ${formatPeriodLabel(m[3] ?? "")}`;
  m = new RegExp(`^contribution\\.v1 ([a-z][a-z0-9_]*) (${PERIOD}) by ([^:]+):(delta|share|magnitude):(.*)$`).exec(l);
  if (m) {
    const [, id = "", period = "", , part, member = ""] = m;
    const who = member === "total" ? "" : ` from ${member}`;
    return `${part === "share" ? "Share of the change in" : "Change in"} ${low(id)}${who}, ${formatPeriodLabel(period)}`;
  }
  m = new RegExp(`^I\\d+ \\S+ ([a-z][a-z0-9_]*)(?:\\|[^=]+=(.*))? (${PERIOD}):([a-z_]+)$`).exec(l);
  if (m && CALC[m[4] ?? ""]) return `${CALC[m[4] ?? ""]} ${low(m[1] ?? "")}${m[2] ? ` for ${m[2]}` : ""}, ${formatPeriodLabel(m[3] ?? "")}`;
  m = new RegExp(`^I\\d+ (?:new_lost|gone_quiet)\\.v1 \\S.* (${PERIOD}):(new_value|lost_value|quiet_total)$`).exec(l);
  if (m) {
    const when = formatPeriodLabel(m[1] ?? "");
    if (m[2] === "new_value") return `Bought in ${when} by those who bought nothing the period before`;
    if (m[2] === "lost_value") return `Bought the period before by those who bought nothing in ${when}`;
    return `Bought since ${when}`;
  }
  m = /^(pareto\.[abc])_(count|value|share)\.([a-z_]+?)_(ttm(?:_prev)?)$/.exec(l);
  if (m) {
    const what = { count: "How many", value: "Sales from the", share: "Share of sales from the" }[m[2] ?? ""];
    return `${what} ${words(m[3] ?? "")}s ${SHARE_OF[m[1] ?? ""]}, ${last(m[4] ?? "")}`;
  }
  m = /^pareto\.members\.([a-z_]+?)_(ttm(?:_prev)?)$/.exec(l);
  if (m) return `How many ${words(m[1] ?? "")}s, ${last(m[2] ?? "")}`;
  m = /^(top|rank)(\d+)_(share|value)\.([a-z_]+?)_(ttm(?:_prev)?)$/.exec(l);
  if (m) {
    const [, kind, n = "", part, of = "", window = ""] = m;
    const who = kind === "top" ? `the ${n === "1" ? `largest ${words(of)}` : `${n} largest ${words(of)}s`}` : `${words(of)} number ${n}`;
    return `${part === "share" ? "Share of sales from" : "Sales from"} ${who}, ${last(window)}`;
  }
  m = new RegExp(`^hhi\\.([a-z_]+?)_(ttm|ttm_prev|${PERIOD})$`).exec(l);
  if (m) return `How much sales rest on a few ${words(m[1] ?? "")}s (0 to 1), ${last(m[2] ?? "")}`;
  m = /^scenario [^:]+:[^:]+:param_([a-z]+)$/.exec(l);
  if (m && PARAM[m[1] ?? ""]) return PARAM[m[1] ?? ""] ?? words(l);
  m = new RegExp(`^([a-z][a-z0-9_]*)_(${PERIOD})$`).exec(l);
  if (m) return `${metric(m[1] ?? "")}, ${formatPeriodLabel(m[2] ?? "")}`;
  return words(l);
}

// What a warning about the files is called: the kinds that the reader and the profiler give their issues.
const ISSUES: Readonly<Record<string, string>> = {
  ambiguous_number: "Numbers that can be read two ways",
  archive: "Compressed file",
  column_left_out: "Column left out",
  date_format_ambiguity: "Dates that can be read two ways",
  date_format_conflict: "Dates written in different ways",
  duplicate_file: "File sent twice",
  entity_link: "Names that look alike",
  future_date: "Dates in the future",
  hidden_sheet: "Hidden sheet",
  missing_cached_value: "Formulas without a saved result",
  missing_id: "Missing numbers of orders or customers",
  missing_value: "Empty cells",
  mixed_currency: "Several currencies",
  needs_ocr: "Scanned file",
  negative_amount: "Amounts below zero",
  negative_quantity: "Quantities below zero",
  no_tables_found: "No table in the file",
  non_monotone_cumulative: "A running total that goes down",
  possible_subtotals: "Totals among the rows",
  prefixed_id: "Order numbers with letters",
  repeated_period: "Two columns for one month",
  total_mismatch: "A total that doesn't add up",
  zero_amount: "Sales without an amount",
  unit_error: "Values in another unit",
  unparseable_value: "Cells that couldn't be read",
};

export const issueName = (kind: string): string => {
  const words = kind.replace(/_/g, " ");
  return ISSUES[kind] ?? words.charAt(0).toUpperCase() + words.slice(1);
};
