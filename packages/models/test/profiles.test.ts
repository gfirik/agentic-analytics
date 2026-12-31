import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { describeRoleModel, profileFor, resolveModelConfig } from "../src/index.ts";

describe("model profiles (models spec §4)", () => {
  it("the free model the README recommends runs in small-model mode without a flag, also with a fallback route", () => {
    const readme = readFileSync(join(import.meta.dirname, "..", "..", "..", "README.md"), "utf8");
    const model = /PLANNER_MODEL=(openai-compatible:groq:[\w./-]+)/.exec(readme)?.[1] ?? "";
    for (const PLANNER_MODEL of [model, `${model}|openai-compatible:cloudflare:@cf/qwen/qwen3.8-27b`]) {
      const { planner } = resolveModelConfig({ PLANNER_MODEL }).models;
      expect(profileFor(describeRoleModel(planner))?.smallModel).toBe(true);
    }
  });

  it("the default local model does too, and an unknown model keeps the full mode", () => {
    expect(profileFor(describeRoleModel(resolveModelConfig({}).models.planner))?.smallModel).toBe(true);
    expect(profileFor("openai-compatible:other:some-model")).toBeUndefined();
  });
});
