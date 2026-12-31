// Public API of @agentic-analytics/core (docs/ARCHITECTURE.md §2): the job runner and the job manager every door uses,
// with their logging. Only what other packages use is exported.

export { confirmJobMetrics } from "./confirm.ts";
export { confirmScreenLines, filesQuestionLines, rolesScreenLines } from "./confirm-text.ts";
export { type Answer, askJob } from "./followup.ts";
export { DRAFTED_METRICS, type JobDeps, type JobOptions, runJob } from "./job.ts";
export { acquireLock, LOCK_FILE } from "./lock.ts";
export { createLogger, jsonLines } from "./log.ts";
export { JobManager, type StoredOptions } from "./manager.ts";
export { ManagerError } from "./manager-error.ts";
export { PipelineError } from "./pipeline.ts";
export type { JobStatus } from "./status-file.ts";
export { ENGINE_VERSION } from "./version.ts";
