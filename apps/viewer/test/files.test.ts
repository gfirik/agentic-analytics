import { expect, it } from "vitest";
import { reportName } from "../src/names.ts";
import { together } from "../src/upload-page.tsx";

const file = (name: string, body = "x") => new File([body], name);

it("files picked in turns add up, and the same name again takes its place", () => {
  const got = together([file("jan.xlsx"), file("feb.xlsx", "old")], [file("feb.xlsx", "newer"), file("mar.xlsx")]);
  expect(got.map((f) => [f.name, f.size])).toEqual([
    ["jan.xlsx", 1],
    ["feb.xlsx", 5],
    ["mar.xlsx", 1],
  ]);
});

it("a downloaded report is called what it is, with no character a computer refuses in a file name", () => {
  expect(reportName("<title>What changed in your business · Jan–Dec 2026</title>")).toBe("What changed in your business, Jan–Dec 2026");
  expect(reportName("<title>A/B: &amp; C?</title>")).toBe("A B C");
  expect(reportName("")).toBe("Sales report");
});
