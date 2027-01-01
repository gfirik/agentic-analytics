import { describe, expect, it } from "vitest";
import { ago, STATUS_WORDS } from "../src/stages.ts";

describe("ago", () => {
  const now = Date.parse("2026-07-10T12:00:00Z");
  const before = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

  it("counts minutes, then hours up to two days, then days", () => {
    expect([0.5, 1, 59, 60, 47 * 60 + 59, 48 * 60, 10 * 24 * 60].map((m) => ago(before(m), now))).toEqual([
      "just now",
      "1 min ago",
      "59 min ago",
      "1 h ago",
      "47 h ago",
      "2 days ago",
      "10 days ago",
    ]);
  });

  it("has words for every job status", () => {
    expect(STATUS_WORDS).toEqual({
      queued: "waiting its turn",
      running: "running",
      awaiting_confirmation: "waiting for your answers",
      done: "done",
      failed: "stopped",
    });
  });
});
