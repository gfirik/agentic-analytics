// Doing without a model step (agent-and-verifier §2): a failed step costs its own text, never the numbers.

/** Model failures a step can do without; anything else is a configuration or engine fault. */
const STEP_FAILURES: ReadonlySet<string> = new Set(["INVALID_OUTPUT", "TIMEOUT", "RATE_LIMITED", "PROVIDER", "INPUT_TOO_LARGE"]);

/**
 * The code of a model failure the step goes on without; anything else is thrown again. With `strict` nothing is done
 * without: an eval scores the model, so a run the provider cut short must fail and not pass as a finished one.
 */
export function lostStep(err: unknown, strict = false): string {
  const code = err instanceof Error && "code" in err ? String(err.code) : "";
  if (strict || !STEP_FAILURES.has(code)) throw err;
  return code;
}
