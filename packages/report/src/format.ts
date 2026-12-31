// Display formatting for facts. Formatting is presentation only: it rounds for reading, it never derives
// a new number (AGENTS.md §2.1). The exact value stays in the fact and in the computation panel.
import type { Fact, RecommendationsNote } from "@agentic-analytics/schema";

const MINUS = "−";
const grouped = (v: number, digits: number) =>
  new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(Math.abs(v));
const sign = (v: number) => (v < 0 ? MINUS : "");

/** A value that `digits` decimals would show as zero although it isn't: two significant digits, or a bound when tiny. */
function small(value: number, digits: number): string | undefined {
  const v = Math.abs(value);
  // Below a billionth it is float noise around an exact zero.
  if (v < 1e-9 || v >= 0.5 * 10 ** -digits) return undefined;
  if (v < 0.0001) return value < 0 ? `>${MINUS}0.0001` : "<0.0001";
  return `${sign(value)}${new Intl.NumberFormat("en-US", { maximumSignificantDigits: 2 }).format(v)}`;
}

export function formatValue(value: number, unit: Fact["unit"]): string {
  // A p-value far below a billionth is still not zero.
  if (unit === "ratio" && value > 0 && value < 1e-9) return "<0.0001";
  const tiny = unit === "percent" ? small(value, 1) : unit === "ratio" || unit === "other" ? small(value, 2) : undefined;
  if (tiny !== undefined) return unit === "percent" ? `${tiny}%` : tiny;
  switch (unit) {
    case "currency":
      // Sums of cents come back from SQL as e.g. 44100.00000000001: whole to the cent reads as whole.
      return `${sign(value)}${grouped(value, Math.abs(value - Math.round(value)) < 0.005 ? 0 : 2)}`;
    case "percent":
      // ≥ 100% reads better without decimals ("108%"); smaller shares keep one ("−17.9%").
      return `${sign(value)}${grouped(value, Math.abs(value) >= 100 ? 0 : 1)}%`;
    case "count":
      return `${sign(value)}${grouped(value, 0)}`;
    case "days":
      return `${sign(value)}${grouped(value, 0)} days`;
    case "ratio":
      return `${sign(value)}${grouped(value, Math.abs(value) >= 100 ? 0 : 2)}`;
    default:
      return `${sign(value)}${grouped(value, Number.isInteger(value) ? 0 : 2)}`;
  }
}

/**
 * Functions whose result, on percentages, is a difference of percentages: percentage points, not a percent change.
 * ("Refunds went from 1.2% to 3.4%": a change of 2.2 pp; "−17.9%" stays a percent change from `pct_change`.)
 */
const POINTS = new Set(["delta", "benchmark_gap.v1", "share_shift"]);

/**
 * A money value names its unit after the number: "40,896,000 USD", "17,776,691.7 million UZS". The scale is the one the
 * file's header states; the value is as in the file, never multiplied (report-schema §3). "XXX" (currency unknown) is not shown.
 */
export function moneySuffix(f: Pick<Fact, "currency" | "scale">): string {
  return `${f.scale ? ` ${f.scale}` : ""}${f.currency && f.currency !== "XXX" ? ` ${f.currency}` : ""}`;
}

/** A metric series value for `aa metrics`: money reads like a fact (grouped, with its scale and currency); other units stay as computed. */
export function formatMetricValue(
  value: number,
  def: { readonly unit: Fact["unit"]; readonly currency?: string | undefined; readonly scale?: Fact["scale"] | undefined },
): string {
  return def.unit === "currency" ? `${formatValue(value, "currency")}${moneySuffix(def)}` : String(Number(value.toFixed(4)));
}

export function formatFact(f: Fact): string {
  if (f.unit === "percent" && f.computation.kind === "function" && POINTS.has(f.computation.fn ?? ""))
    return `${sign(f.value)}${grouped(f.value, 1)} pp`;
  return f.unit === "currency" ? `${formatValue(f.value, f.unit)}${moneySuffix(f)}` : formatValue(f.value, f.unit);
}

/**
 * The same number short enough for a chart's edge: "62.6B", "1.2M"; from a thousand up without decimals ("13,334");
 * smaller as elsewhere. No currency.
 */
export function formatShort(f: Pick<Fact, "value" | "unit">): string {
  if (Math.abs(f.value) < 1e6) return formatValue(Math.abs(f.value) >= 1000 ? Math.round(f.value) : f.value, f.unit);
  const v = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(Math.abs(f.value));
  return `${sign(f.value)}${v}${f.unit === "percent" ? "%" : ""}`;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-01".."2026-06" → "Jan–Jun 2026"; "0000".."9999" (no dates found) → "no period"; other bounds are shown as given. */
export function formatPeriod(from: string, to: string): string {
  // A job that found no dates keeps the placeholder bounds 0000 and 9999 (report-schema §1): there is no period to show.
  if (from === "0000" && to === "9999") return "no period";
  const a = /^(\d{4})-(\d{2})$/.exec(from);
  const b = /^(\d{4})-(\d{2})$/.exec(to);
  if (from === to) return formatPeriodLabel(from);
  if (a && b) {
    const ma = MONTH_NAMES[Number(a[2]) - 1];
    const mb = MONTH_NAMES[Number(b[2]) - 1];
    return a[1] === b[1] ? `${ma}–${mb} ${b[1]}` : `${ma} ${a[1]} – ${mb} ${b[1]}`;
  }
  return `${from} – ${to}`;
}

/** One period as a reader says it: "Mar 2026", "Q1 2026", "week 7 of 2026"; days and years as given. */
export function formatPeriodLabel(period: string): string {
  const month = /^(\d{4})-(\d{2})$/.exec(period);
  if (month) return `${MONTH_NAMES[Number(month[2]) - 1] ?? month[2]} ${month[1]}`;
  const quarter = /^(\d{4})-(Q[1-4])$/.exec(period);
  if (quarter) return `${quarter[2]} ${quarter[1]}`;
  const week = /^(\d{4})-W(\d{2})$/.exec(period);
  return week ? `week ${Number(week[2])} of ${week[1]}` : period;
}

/** The same with the month's whole name, for a title: "December 2026". */
export function longPeriod(period: string): string {
  const month = /^(\d{4})-(\d{2})$/.exec(period);
  if (!month) return formatPeriodLabel(period);
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${period}-01T00:00:00Z`));
}

/** A period's name along a chart: "Dec"; the year goes with the first one and with every January. */
export function shortPeriod(period: string, withYear: boolean): string {
  const month = /^(\d{4})-(\d{2})$/.exec(period);
  if (!month) return formatPeriodLabel(period);
  return `${MONTH_NAMES[Number(month[2]) - 1]}${withYear || month[2] === "01" ? ` ${month[1]}` : ""}`;
}

/** A size in words, for a title: "5.3 million UZS"; below a million as elsewhere. The sentence around it says which way. */
export function formatWords(f: Fact): string {
  const v = Math.abs(f.value);
  if (v < 1e6) return formatFact({ ...f, value: v });
  const words = new Intl.NumberFormat("en-US", { notation: "compact", compactDisplay: "long", maximumFractionDigits: 1 }).format(v);
  return `${words}${f.unit === "percent" ? "%" : f.unit === "currency" ? moneySuffix(f) : ""}`;
}

/** The periods of a sentence as a reader says them: "in 2026-03" → "in Mar 2026". What stands in “…” is data and stays as written. */
export const plainPeriods = (text: string): string =>
  text.replace(/“[^”]*”|(?<![\w-])\d{4}-(?:\d{2}|Q[1-4]|W\d{2})(?![\w-])/g, (m) => (m.startsWith("“") ? m : formatPeriodLabel(m)));

/** Spreadsheet cell values for the evidence viewer, shown as the owner typed them. */
export function formatCell(v: string | number | null, header: string): string {
  if (v === null) return "";
  if (typeof v === "string") return v;
  // "rate" as its own word (Refund rate, refund_rate, refundRate), never inside one ("Corporate client", "Separate fee").
  if ((/(?:^|[^a-z])rates?(?:$|[^a-z])|%/i.test(header) || /[a-z]Rates?\b/.test(header)) && Math.abs(v) < 1)
    return `${sign(v)}${grouped(v * 100, 1)}%`;
  return `${sign(v)}${grouped(v, Number.isInteger(v) ? 0 : 2)}`;
}

const RECOMMENDATIONS_NOTE_TEXT: Record<RecommendationsNote, string> = {
  step_failed:
    "No advice this time: the AI model gave no answer that could be used, which also happens when its free limit is used up. The findings above still stand. To try again, make the report again later.",
  no_model: "This report was made without an AI model, so it has no recommendations. The findings above are computed and checked by code.",
  none_passed: "Recommendations were drafted but none passed the checks. The findings above still stand.",
};

/** The line shown where recommendations would be when there are none (report-schema §1); undefined when no note applies. */
export function recommendationsNote(r: { readonly recommendations_note?: RecommendationsNote | undefined }): string | undefined {
  return r.recommendations_note ? RECOMMENDATIONS_NOTE_TEXT[r.recommendations_note] : undefined;
}

/** Row numbers as a short label: consecutive rows become a range, gaps join ranges with commas, and past two ranges the rest is "+N more". */
export function rowLabel(rows: readonly number[]): string {
  const sorted = [...new Set(rows)].sort((a, b) => a - b);
  const ranges: [number, number][] = [];
  for (const r of sorted) {
    const last = ranges.at(-1);
    if (last && r === last[1] + 1) last[1] = r;
    else ranges.push([r, r]);
  }
  const text = ([a, b]: [number, number]) => (a === b ? `r${a}` : `r${a}\u2013r${b}`);
  const shown = ranges.slice(0, 2).map(text).join(", ");
  const rest = ranges.slice(2).reduce((n, [a, b]) => n + b - a + 1, 0);
  return rest ? `${shown} +${rest} more` : shown;
}

/** The "Exact value" line of the number panel: the stored value without binary float noise (44100.000000000065 reads 44100), never grouped or rounded further. */
export function formatExact(f: Pick<Fact, "value" | "unit" | "currency" | "scale">): string {
  return `${Number(f.value.toPrecision(14))}${moneySuffix(f)}${f.unit === "percent" ? " %" : ""}`;
}

/** The panel's Metric line. The description already ends in "(assumed)" for an assumed metric, so the marker is added only when it is missing. */
export function metricLine(m: { readonly label: string; readonly plain: string; readonly status?: string | undefined }): string {
  const marker = " (assumed)";
  return `${m.label}: ${m.plain}${m.status === "assumed" && !m.plain.endsWith(marker) ? marker : ""}`;
}
