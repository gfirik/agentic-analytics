/** One check the verifier made, a row of the `verification` table (agent-and-verifier §7). */
export interface CheckRow {
  readonly check: "V1" | "V2" | "V3" | "V4" | "V5" | "V6" | "V7" | "V8";
  readonly passed: boolean;
  readonly fact?: string;
  readonly claim?: string;
  /** Where the claim sits ("finding F1", "recommendation R2"); stored as the check's claim reference. */
  readonly where?: string;
  readonly detail: string;
}
