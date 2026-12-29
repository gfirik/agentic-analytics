// What a sentence says about its numbers (agent-and-verifier §7), rule by rule.
import type { Fact } from "@agentic-analytics/schema";
import { describe, expect, it } from "vitest";
import { FALL_BY, FALL_WORDS, RISE_WORDS } from "../src/directions.ts";
import { dataNames } from "../src/labels.ts";
import { meaningProblem, numberWord, withoutNames } from "../src/meaning.ts";
import { unsupportedWords } from "../src/supported.ts";

const fact = (id: string, label: string, value: number, fn?: string, inputs: string[] = []) =>
  ({ id, label, value, computation: fn ? { kind: "function", fn, inputs } : { kind: "sql", sql: "" } }) as unknown as Fact;
const facts = new Map(
  [
    fact("N1", "revenue_2026-03", 44100),
    fact("N2", "revenue_2026-04", 36200),
    fact("N3", "I1 period_change.v1 revenue 2026-04:change", -7900, "delta", ["N2", "N1"]),
    fact("N4", "I1 period_change.v1 revenue 2026-04:magnitude", 7900, "abs", ["N3"]),
  ].map((f) => [f.id, f]),
);

describe("number words", () => {
  it("finds a number spelled out, and leaves quotes and plain idioms alone", () => {
    expect(numberWord("Revenue doubled in April.")).toBe("doubled");
    expect(numberWord("Выручка упала вдвое.")).toBe("вдвое");
    expect(numberWord("The customer wrote “two orders are late”.")).toBeUndefined();
    expect(numberWord("It fell in the second half, one of the largest falls.")).toBeUndefined();
  });

  it("does not read a metric's own name as a statement", () => {
    const names = ["Card spending (NZD million)", "card_spend"];
    expect(numberWord(withoutNames("Card spending (NZD million) went from {{N1}} to {{N2}}.", names))).toBeUndefined();
    expect(numberWord(withoutNames("Card spending (NZD million) fell by two million.", names))).toBe("two");
  });
});

describe("direction, period and order", () => {
  it("holds a direction word to the sign of the change beside it", () => {
    expect(meaningProblem("Revenue rose {{N4}}.", facts)).toMatch(/disagrees with \{\{N4\}\}/);
    expect(meaningProblem("Revenue fell {{N4}}.", facts)).toBeUndefined();
  });

  it("holds a named month and a before and after to the facts", () => {
    expect(meaningProblem("Revenue was {{N2}} in June 2026.", facts)).toMatch(/not its period/);
    expect(meaningProblem("Revenue was {{N2}} in April 2026.", facts)).toBeUndefined();
    // Russian and Uzbek months take endings.
    expect(meaningProblem("Выручка {{N2}} в июне.", facts)).toMatch(/not its period/);
    expect(meaningProblem("Выручка {{N2}} в апреле.", facts)).toBeUndefined();
    expect(meaningProblem("Tushum iyunda {{N2}}.", facts)).toMatch(/not its period/);
    expect(meaningProblem("Tushum aprelda {{N2}}.", facts)).toBeUndefined();
    expect(meaningProblem("Revenue went from {{N2}} to {{N1}}.", facts)).toMatch(/swapped/);
  });

  it("a metric named after a direction does not state one", () => {
    const up = new Map([fact("N1", "lost_customers_2026-03", 4), fact("N2", "lost_customers_2026-04", 9)].map((f) => [f.id, f]));
    const text = "Lost customers went from {{N1}} to {{N2}}.";
    expect(meaningProblem(text, up)).toBeDefined();
    expect(meaningProblem(withoutNames(text, ["Lost customers"]), up)).toBeUndefined();
  });
});

describe("one list of direction words", () => {
  it("a word of decline is followed by a size, in every form of the word", () => {
    for (const text of ["fell {{N3}}", "falling by {{N3}}", "a drop of about {{N3}}", "упала на {{N3}}"])
      expect(
        [...text.matchAll(FALL_BY)].map((m) => m[1]),
        text,
      ).toEqual(["N3"]);
    expect([..."stood at {{N3}} after the fall".matchAll(FALL_BY)]).toEqual([]);
  });

  it("a title may use any of them, but not a word that states an event", () => {
    expect(unsupportedWords("Revenue shrank in April", ["Revenue", FALL_WORDS])).toEqual([]);
    expect(unsupportedWords("Revenue lost in April", ["Revenue", FALL_WORDS])).toEqual(["lost"]);
    expect(unsupportedWords("Revenue shrank in April", ["Revenue", RISE_WORDS])).toEqual(["shra"]);
  });
});

it("a decomposed column's own name counts as a name from the data", () => {
  expect(dataNames("contribution.v1 spend 2020-04 by series_title_2:delta:Durables")).toEqual(
    expect.arrayContaining(["series_title_2", "Durables"]),
  );
});
