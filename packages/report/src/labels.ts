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
  m = /^scenario [^:]+:[^:]+:param_([a-z]+)$/.exec(l);
  if (m && PARAM[m[1] ?? ""]) return PARAM[m[1] ?? ""] ?? words(l);
  m = new RegExp(`^([a-z][a-z0-9_]*)_(${PERIOD})$`).exec(l);
  if (m) return `${metric(m[1] ?? "")}, ${formatPeriodLabel(m[2] ?? "")}`;
  return words(l);
}
