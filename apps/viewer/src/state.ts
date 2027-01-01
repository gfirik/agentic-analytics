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
  /** The highest event seq read: what "Confirm" or "Resume" leaves behind, to be replayed as history. */
  readonly seen?: number;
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

/** A report made again runs its steps once more: what its history says of the steps after this one is over. */
const startAt = (stages: JobView["stages"], stage: Stage): JobView["stages"] => ({
  ...stages,
  ...Object.fromEntries(STAGES.slice(STAGES.indexOf(stage) + 1).map((s) => [s, "pending"])),
  [stage]: "running",
});

/** A job waiting behind another: what it finished stands, and nothing in its history says it runs or stopped now. */
export function queuedView(v: JobView): JobView {
  const { message: _, error: __, ...rest } = v;
  const stages = Object.fromEntries(STAGES.map((s) => [s, v.stages[s] === "done" || v.stages[s] === "skipped" ? v.stages[s] : "pending"]));
  return { ...rest, stages: stages as JobView["stages"], phase: "running" };
}

export function reduce(v: JobView, e: JobEvent | Continued): JobView {
  if (e.type === "continued") {
    const seen = v.seen ?? -1;
    return { ...initialView(), seen, after: seen };
  }
  // The status reply's failure (seq -1) comes after the stream's own events: it must not lower what was seen.
  return { ...apply(v, e), seen: Math.max(v.seen ?? -1, e.seq) };
}

function apply(v: JobView, e: JobEvent): JobView {
  // seq -1 is the server's own "events can't be read", never part of the history.
  if ((e.type === "failed" || e.type === "awaiting_confirmation") && e.seq >= 0 && v.after !== undefined && e.seq <= v.after) return v;
  const set = (stage: Stage, state: StageState) => ({ ...v.stages, [stage]: state });
  switch (e.type) {
    case "stage_started":
      return { ...v, stages: skipBefore(startAt(v.stages, e.stage), STAGES.indexOf(e.stage)), phase: "running" };
    case "stage_completed":
      return { ...v, stages: set(e.stage, "done") };
    case "progress":
      return e.message ? { ...v, message: e.message } : v;
    case "warning":
      return { ...v, warnings: [...v.warnings, e.message] };
    case "awaiting_confirmation":
      return { ...v, stages: set("AWAIT_CONFIRM", "waiting"), phase: "awaiting_confirmation" };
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
      };
    default:
      return v;
  }
}
