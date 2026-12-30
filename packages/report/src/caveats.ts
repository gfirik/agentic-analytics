// The order a finding lists its assumptions in.
import type { AssumptionCaveat } from "@agentic-analytics/schema";

const CAVEAT_ORDER: readonly AssumptionCaveat[] = ["seasonal", "nominal"];
/** A finding's assumption ids with the engine caveats first (seasonal, then nominal), the rest in their order. */
export function assumesOrder(ids: readonly string[], caveats: ReadonlyMap<string, AssumptionCaveat>): string[] {
  const rank = (id: string) => {
    const i = CAVEAT_ORDER.findIndex((c) => c === caveats.get(id));
    return i < 0 ? CAVEAT_ORDER.length : i;
  };
  return [...ids].sort((a, b) => rank(a) - rank(b));
}
