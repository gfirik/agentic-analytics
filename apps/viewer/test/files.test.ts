import { expect, it } from "vitest";
import { reportName } from "../src/names.ts";
import { together } from "../src/upload-page.tsx";

const file = (name: string, body = "x") => new File([body], name);

it("files picked in turns add up: the same file once, another one with its name beside it", () => {
  const jan = file("report.xlsx", "january");
  const first = together([], [jan]);
  const both = together(first, [file("report.xlsx", "feb")]);
  expect(both.map((f) => [f.name, f.size])).toEqual([
    ["report.xlsx", 7],
    ["report (2).xlsx", 3],
  ]);
  expect(together(both, [jan])).toHaveLength(2);
});

it("a downloaded report is called what it is, with no character a computer refuses in a file name", () => {
  expect(reportName("<title>What changed in your business · Jan–Dec 2026</title>")).toBe("What changed in your business, Jan–Dec 2026");
  expect(reportName("<title>A/B: &amp; C?</title>")).toBe("A B C");
  expect(reportName("")).toBe("Sales report");
});
