import { sql, Workspace } from "@agentic-analytics/store";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aboutMember, namesMember } from "../src/about.ts";
import type { Extract } from "../src/extractor.ts";

describe("whose document is it (agent-and-verifier §3)", () => {
  it.each([
    ["Purchasing team\nHotel Group", "OOO Hotel Group", true],
    ["Yours, Green Leaf", "Green Leaf Bakery", true],
    ["Purchasing team\nHotel Group", "Green Leaf Bakery", false],
    ["С уважением, ООО «Ромашка»", "Ромашка", true],
    ["Our group of suppliers", "Hotel Group", false],
    ["anything", "", false],
  ])("%j names %j: %j", (text, member, named) => expect(namesMember(text, member)).toBe(named));

  let ws: Workspace;
  beforeAll(async () => {
    ws = await Workspace.open();
    for (const [id, kind, text] of [
      ["D1", "email", "We are pausing our standing order.\nHotel Group"],
      ["D2", "document", "Wholesale prices increase from 15 March."],
    ])
      await ws.run(sql`INSERT INTO sources (id, file_id, kind, text) VALUES (${id as string}, 'F1', ${kind as string}, ${text as string})`);
  });
  afterAll(() => ws.close());
  const extract = (id: string, source_id: string, file: string) => ({ id, file, citation: { source_id } }) as unknown as Extract;
  const all = [extract("E1", "D1", "mail.eml"), extract("E2", "D2", "prices.pdf")];

  it("one customer's email is left out of another customer's finding; a price list stays, as something that only coincided", async () => {
    const r = await aboutMember(ws, { dimension: "customer", value: "Green Leaf Bakery" }, all);
    expect(r.evidence.map((e) => e.id)).toEqual(["E2"]);
    expect([...r.unnamed]).toEqual(["E1", "E2"]);
  });

  it("the customer's own email stays as a reason, and a finding about the whole business keeps everything", async () => {
    const own = await aboutMember(ws, { dimension: "customer", value: "OOO Hotel Group" }, all);
    expect(own.evidence.map((e) => e.id)).toEqual(["E1", "E2"]);
    expect([...own.unnamed]).toEqual(["E2"]);
    expect((await aboutMember(ws, undefined, all)).unnamed.size).toBe(0);
  });
});
