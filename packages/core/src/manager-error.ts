// The one typed error the job manager and its parts throw; every door maps its `code`.
import type { RoleErrorCode } from "@agentic-analytics/profile";

export class ManagerError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "BUSY" | "NOT_READY" | "BAD_REQUEST" | "FINISHED" | "NO_MODEL" | RoleErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ManagerError";
  }
}
