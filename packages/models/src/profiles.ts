// Per-model facts (docs/specs/models.md §4), from our own eval runs (evals/RESULTS.md); never from launch headlines.
export interface ModelProfile {
  /** As `describeRoleModel` names it: "ollama:qwen3.5:9b". */
  readonly id: string;
  /** Small-model mode: fewer findings explained, a form instead of the tool loop, and requests a free tier's limit lets through (agent-and-verifier §3, §8.1). */
  readonly smallModel: boolean;
  /** Where known, for the ablation eval's defaults (evals/ablation). */
  readonly contextTokens?: number;
  readonly toolCalling?: "reliable" | "flaky" | "none";
}

/**
 * The planners the docs recommend. The free tiers were only ever run to the end in small-model mode: in the full mode one
 * report with documents took over 20 minutes, waiting for tokens (2026-12-31), and a person on the page has no flag to pass.
 */
export const MODEL_PROFILES: readonly ModelProfile[] = [
  { id: "openai-compatible:groq:qwen/qwen3.8-27b", smallModel: true },
  { id: "openai-compatible:groq:openai/gpt-oss-120b", smallModel: true },
  { id: "openai-compatible:groq:openai/gpt-oss-20b", smallModel: true },
  { id: "ollama:qwen3.5:9b", smallModel: true },
];

export function profileFor(id: string): ModelProfile | undefined {
  return MODEL_PROFILES.find((p) => p.id === id);
}
