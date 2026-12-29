// The live job view's state, folded from job events (interfaces §1 SSE). Pure, so it is tested without a browser.
import type { JobEvent, Stage } from "@agentic-analytics/schema";
import { STAGES } from "@agentic-analytics/schema/stages";

export { STAGES };

export type StageState = "pending" | "running" | "done" | "waiting" | "failed" | "skipped";

export interface JobView {
  readonly stages: Readonly<Record<Stage, StageState>>;
  readonly message?: string;
  readonly warnings: readonly string[];
  readonly phase: "running" | "awaiting_confirmation" | "done" | "failed";
  readonly error?: string;
  /** The seq of the last pause or failure shown: a replay of it after "Confirm" or "Resume" is history, not news. */
  readonly stoppedAt?: number;
  /** Pauses and failures up to this seq are behind us. */
  readonly after?: number;
}

/** The person confirmed or resumed: the view starts again, and the new stream replays the job's events. */
export interface Continued {
  readonly type: "continued";
}

export function initialView(): JobView {
  return { stages: Object.fromEntries(STAGES.map((s) => [s, "pending"])) as Record<Stage, StageState>, warnings: [], phase: "running" };
}

/** The pipeline runs in order, so a stage still pending when a later one starts was skipped. */
const skipBefore = (stages: JobView["stages"], end: number): JobView["stages"] => ({
  ...stages,
  ...Object.fromEntries(
    STAGES.slice(0, end)
      .filter((s) => stages[s] === "pending")
      .map((s) => [s, "skipped"]),
  ),
});

export function reduce(v: JobView, e: JobEvent | Continued): JobView {
  if (e.type === "continued") return { ...initialView(), after: Math.max(v.after ?? -1, v.stoppedAt ?? -1) };
  // seq -1 is the server's own "events can't be read", never part of the history.
  if ((e.type === "failed" || e.type === "awaiting_confirmation") && e.seq >= 0 && v.after !== undefined && e.seq <= v.after) return v;
  const set = (stage: Stage, state: StageState) => ({ ...v.stages, [stage]: state });
  switch (e.type) {
    case "stage_started":
      return { ...v, stages: skipBefore(set(e.stage, "running"), STAGES.indexOf(e.stage)), phase: "running" };
    case "stage_completed":
      return { ...v, stages: set(e.stage, "done") };
    case "progress":
      return e.message ? { ...v, message: e.message } : v;
    case "warning":
      return { ...v, warnings: [...v.warnings, e.message] };
    case "awaiting_confirmation":
      return { ...v, stages: set("AWAIT_CONFIRM", "waiting"), phase: "awaiting_confirmation", stoppedAt: e.seq };
    case "done": {
      const { message: _, ...rest } = v;
      return { ...rest, stages: skipBefore(v.stages, STAGES.length), phase: "done" };
    }
    case "failed":
      return {
        ...v,
        ...(e.stage ? { stages: set(e.stage, "failed") } : {}),
        phase: "failed",
        error: `${e.error.code}: ${e.error.message}`,
        stoppedAt: e.seq,
      };
    default:
      return v;
  }
}
