// Finding titles written by code from what was measured: metric, member, direction, period and the top driver
// (agent-and-verifier §7). The verifier uses one whenever the model's title is not supported by the finding.
import type { Claim, Fact, Finding, MetricDef } from "@agentic-analytics/schema";
import { label, q } from "./text-rules.ts";

/** What a finding is called when its title is not supported and nothing measured can write one. */
export const NEUTRAL_TITLE = "A change worth a look";

/** The member a fact is for: a measured one ("revenue[country=Denmark]_2011-11") or its change ("revenue|country=Denmark 2011-11:change"). */
const MEMBERS = [/\[[^=\]]+=(.*)\]_[^\]]*$/, /\|[^=|]+=(.*) \S+:\w+$/];
const PERIOD = /(?:_| )(\d{4}(?:-\d{2}){0,2}|\d{4}-[QW]\d{1,2})(?=$|:| by )/;

/** How a concentration claim opens (claims.ts): the member, the metric and the period; its share fact names no metric. */
const TOP_SHARE = /“([^”]*)” made up \{\{N\d+\}\} of (.+?) in (\d{4}(?:-[\dQW-]+)?)/;

/** How a stopped customer's claim opens (claims.ts). */
const QUIET = /^(“[^”]*”) has bought nothing since (\d{4}(?:-[\dQW-]+)?)\./;

/** How a claim about buyers or items that came or went opens (claims.ts): who, the metric, and the period with nothing in it. */
const CAME_OR_WENT =
  /^(“[^”]*”)((?:, “[^”]*”)*) brought \{\{N\d+\}\} of (.+?) in (\d{4}(?:-[\dQW-]+)?) and nothing in (\d{4}(?:-[\dQW-]+)?)/;

/** How a claim about a member's share opens (claims.ts): the member, the metric and the period it moved to. */
const SHARE_MOVED = /^The share of (“[^”]*”) in (.+?) moved by \{\{(N\d+)\}\} from \S+ to (\d{4}(?:-[\dQW-]+)?)\./;

/** A decomposition's fact for one member ("… by channel:delta:wholesale"). */
const PART = / by [^:]+:delta:(.+)$/;
const measuredMember = (label: string): string | undefined => MEMBERS.map((r) => r.exec(label)?.[1]).find((m) => m !== undefined);

/** The member a fact's label names, when it is for one. */
export const labelMember = (label: string): string | undefined => measuredMember(label) ?? PART.exec(label)?.[1];

/** The period a fact's label names, when it names one. */
export const labelPeriod = (label: string): string | undefined => PERIOD.exec(label)?.[1];

/** A finding's measured fact behind a derived one: follows first inputs down to the fact that carries the metric. */
function measured(f: Fact | undefined, facts: ReadonlyMap<string, Fact>): Fact | undefined {
  let at = f;
  for (let i = 0; at && !at.metric_id && i < 5; i++) at = facts.get(at.computation.inputs?.[0] ?? "");
  return at;
}

export function codeTitle(
  finding: Pick<Finding, "claims" | "drivers" | "type">,
  facts: ReadonlyMap<string, Fact>,
  defs: readonly MetricDef[],
): string | undefined {
  // The code-written claims: they carry grade `observed` and their numbers; the first one states the change itself.
  const observed = finding.claims.filter((c: Claim) => c.causal_grade === "observed" && c.facts.length > 0);
  const first = observed[0];
  if (!first) return undefined;
  const share = finding.type === "concentration_risk" ? TOP_SHARE.exec(first.text) : null;
  if (share) return `${share[2]} depends heavily on ${q(share[1])} in ${share[3]}`;
  const quiet = QUIET.exec(first.text);
  if (quiet) return `${quiet[1]} has bought nothing since ${quiet[2]}`;
  const shift = SHARE_MOVED.exec(first.text);
  if (shift) {
    const [, who, metric, by = "", period] = shift;
    return `The share of ${who} in ${metric} ${(facts.get(by)?.value ?? 0) < 0 ? "fell" : "rose"} in ${period}`;
  }
  const moved = CAME_OR_WENT.exec(first.text);
  if (moved) {
    const [, who, more, metric, had = "", none = ""] = moved;
    const from = `${metric} from ${who}${more ? " and others" : ""}`;
    return had < none ? `No ${from} in ${none}` : `${from} in ${had}, after none in ${none}`;
  }
  const list = first.facts.map((id) => facts.get(id)).filter((f): f is Fact => f !== undefined);
  const change = list.find((f) => f.computation.fn === "delta");
  const source = measured(change ?? list[0], facts);
  const def = defs.find((d) => d.id === source?.metric_id);
  if (!source || !def) return undefined;
  const member = measuredMember(source.label);
  const what = `${label(def.label)}${member ? ` for ${q(member)}` : ""}`;
  const period = labelPeriod((change ?? source).label);
  const when = period ? ` in ${period}` : "";
  const slope = list.find((f) => f.computation.fn === "theil_sen");
  if (slope) return `${what} has been ${slope.value < 0 ? "falling" : "rising"}`;
  if (change) {
    const direction = change.value < 0 ? "fell" : change.value > 0 ? "rose" : "did not change";
    const driver = finding.drivers?.find((d) => d.label !== "“(other)”");
    const by = driver ? facts.get(driver.fact)?.value : undefined;
    const mostly = driver && by !== undefined && Math.sign(by) === Math.sign(change.value) ? `, mostly ${driver.label}` : "";
    return `${what} ${direction}${when}${mostly}`;
  }
  return `${what} changed${when}`;
}
