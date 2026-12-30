// A column built from several sheet columns (months across the sheet) has no letter, and none is made up.
import { ingest } from "@agentic-analytics/ingest";
import { profileJob } from "@agentic-analytics/profile";
import { type Report, TableExcerpt } from "@agentic-analytics/schema";
import { Workspace } from "@agentic-analytics/store";
import { describe, expect, it } from "vitest";
import { buildEvidence } from "../src/evidence.ts";

describe("evidence excerpts of a pivoted table", () => {
  it("leaves the letter out and stays valid", async () => {
    const ws = await Workspace.open();
    try {
      const bytes = new TextEncoder().encode("Client,Jan 2026,Feb 2026,Mar 2026\na,1,2,3\nb,4,5,6\nc,7,8,9\n");
      await profileJob(ws, await ingest([{ name: "w.csv", bytes }]), { today: "2026-07-01" });
      const report = {
        summary: { bullets: [] },
        findings: [],
        recommendations: [],
        facts: [],
        data_quality: [{ citations: [{ source_id: "T1", rows: [2] }] }],
      } as unknown as Report;
      const [excerpt] = await buildEvidence(ws, report);
      expect(TableExcerpt.parse(excerpt).columns).toEqual([{ name: "Client" }, { name: "period" }, { name: "value" }]);
    } finally {
      ws.close();
    }
  });
});
