// The event stream of one job (interfaces §1): its history, then live events, over Server-Sent Events.
import { type JobManager, ManagerError } from "@agentic-analytics/core";
import type { SSEStreamingApi } from "hono/streaming";

/** How soon a job that another process runs (or a confirm holds) is asked for again. */
const RETRY_MS = 500;

export async function relayEvents(
  manager: JobManager,
  id: string,
  stream: SSEStreamingApi,
  onError: ((err: unknown) => void) | undefined,
): Promise<void> {
  // Only a live terminal event ends the stream: a resumed job's history holds an earlier `awaiting_confirmation`.
  let live = false;
  let aborted = false;
  let writes = Promise.resolve();
  // One failed write ends the stream: later events are not written to it, the handler returns, and the error is
  // reported once instead of becoming an unhandled rejection.
  let broken = false;
  let end = () => {};
  const send = (m: { event: string; id?: string; data: string }) => {
    writes = writes
      .then(() => (broken || aborted ? undefined : stream.writeSSE(m)))
      .catch((err: unknown) => {
        broken = true;
        onError?.(err instanceof Error ? err : new Error(String(err)));
        end();
      });
  };
  let unsubscribe: (() => void) | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const finished = new Promise<void>((resolve) => {
    end = resolve;
    stream.onAbort(() => {
      aborted = true;
      resolve();
    });
    const follow = (): void =>
      void manager
        .subscribe(id, (e) => {
          send({ event: e.type, id: String(e.seq), data: JSON.stringify(e) });
          if (live && (e.type === "done" || e.type === "failed" || e.type === "awaiting_confirmation")) void writes.then(resolve);
        })
        .then(async (u) => {
          // The client left while the history was read: `finished` already ran its cleanup, so drop the listener
          // here, or it stays registered for the life of the process.
          if (aborted) {
            u();
            return;
          }
          unsubscribe = u;
          live = true;
          const s = await manager.status(id);
          if (s.status !== "running" && s.status !== "queued") void writes.then(resolve);
        })
        // The job was deleted mid-request, or its history can't be read: end the stream with one error event. An
        // unhandled rejection here would end the whole process.
        .catch((err: unknown) => {
          // Busy is not a failure: the job is alive elsewhere, and its events can be read when it lets go.
          if (err instanceof ManagerError && err.code === "BUSY") {
            if (!aborted) retry = setTimeout(follow, RETRY_MS);
            return;
          }
          const code = err instanceof ManagerError ? err.code : "INTERNAL";
          if (!(err instanceof ManagerError)) onError?.(err instanceof Error ? err : new Error(String(err)));
          // A `failed` job event (no seq of its own: -1), so every client that follows the stream shows it.
          const failed = {
            job_id: id,
            seq: -1,
            at: new Date().toISOString(),
            type: "failed",
            error: { code, message: "the job's events could not be read" },
          };
          send({ event: "failed", data: JSON.stringify(failed) });
          void writes.then(resolve);
        });
    follow();
  });
  await finished;
  clearTimeout(retry);
  unsubscribe?.();
}
