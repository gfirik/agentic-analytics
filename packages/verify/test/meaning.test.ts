// What a sentence says about its numbers (agent-and-verifier §7), rule by rule.
import type { Fact, Finding, MetricDef } from "@agentic-analytics/schema";
import { describe, expect, it } from "vitest";
import { FALL_BY } from "../src/directions.ts";
import { dataNames } from "../src/labels.ts";
import { meaningProblem, numberWord, withoutNames } from "../src/meaning.ts";
import { titleProblem } from "../src/title-check.ts";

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
});

it("a decomposed column's own name counts as a name from the data", () => {
  expect(dataNames("contribution.v1 spend 2020-04 by series_title_2:delta:Durables")).toEqual(
    expect.arrayContaining(["series_title_2", "Durables"]),
  );
});

describe("true sentences are kept", () => {
  const more = new Map([
    ...facts,
    ["N7", fact("N7", "contribution.v1 revenue 2026-04 by channel:delta:retail", 600, "delta", [])] as const,
  ]);
  it.each([
    // The month of a cause is not the month of the number.
    "After the February price increase, revenue fell from {{N1}} to {{N2}}.",
    "Revenue changed by {{N3}} after the price increase in February.",
    "Revenue ended up at {{N2}}, {{N4}} below March.",
    "In April 2026, revenue was {{N2}}.",
    // A direction word that is about something else, or is no direction at all.
    "Retail's extra {{N7}} only partly offset the wholesale drop.",
    "Start-up customers accounted for {{N3}} of the change.",
    "Follow-up orders account for {{N3}}.",
    "Revenue ended up {{N4}} lower.",
    "After the drop in March, retail rose {{N7}}.",
    "Revenue was {{N2}} in Q2 2026.",
  ])("%s", (text) => expect(meaningProblem(text, more)).toBeUndefined());
});

describe("wrong sentences are refused", () => {
  const more = new Map([...facts, ["N5", fact("N5", "orders_2026-03", 100)] as const, ["N6", fact("N6", "orders_2026-04", 140)] as const]);
  it.each([
    "Revenue rose to {{N2}} in April 2026.",
    "Orders rose from {{N5}} to {{N6}} and revenue rose from {{N1}} to {{N2}}.",
    "Orders rose from {{N5}} to {{N6}} while revenue rose from {{N1}} to {{N2}}.",
    "Orders fell from {{N5}} to {{N6}} while revenue fell from {{N1}} to {{N2}}.",
    "Revenue increased in April, by {{N4}}.",
    "Revenue soared by {{N4}}.",
    "Revenue ended {{N4}} higher.",
    "Рост выручки на {{N4}}.",
    "Tushum {{N4}} oshgan.",
    "Tushum o‘sdi {{N4}}.",
    "Revenue was {{N2}} in Q3 2026.",
    "Revenue was {{N2}} in Jun 2026.",
    "Revenue was {{N2}} in the third quarter.",
    "In June 2026, revenue was {{N2}}.",
  ])("%s", (text) => expect(meaningProblem(text, more)).toBeDefined());

  it.each(["fell by a third to", "grew tenfold", "Выручка удвоилась", "ушли шесть клиентов", "Uchta mijoz ketdi"])(
    "number word: %s",
    (text) => expect(numberWord(text)).toBeDefined(),
  );
});

describe("titles and headlines", () => {
  const finding = (id: string, ids: string[], quote?: string) =>
    ({
      id,
      drivers: id === "F1" ? [{ label: "wholesale", fact: "N3" }] : [],
      claims: [{ text: "", facts: ids, citations: quote ? [{ source_id: "S1", quote }] : [], causal_grade: "observed" }],
    }) as unknown as Finding;
  const all = new Map([
    ...facts,
    ["R1", fact("R1", "refund_rate_2026-03", 2)] as const,
    ["R2", fact("R2", "refund_rate_2026-04", 5)] as const,
    ["R3", fact("R3", "I2 period_change.v1 refund_rate 2026-04:change", 3, "delta", ["R2", "R1"])] as const,
  ]);
  const ctx = {
    facts: all,
    defs: [
      { id: "revenue", label: "Revenue" },
      { id: "refund_rate", label: "Refund rate" },
    ] as unknown as MetricDef[],
    metricsOf: (id: string) => new Set([id.startsWith("R") ? "refund_rate" : "revenue"]),
  };
  const both = [finding("F1", ["N1", "N2", "N3"], "we pause our standing order"), finding("F2", ["R1", "R2", "R3"])];
  const problem = (text: string, about = both) => titleProblem(text, about, ctx);

  it("each metric keeps its own direction", () => {
    expect(problem("Revenue fell and refund rate rose in April 2026")).toBeUndefined();
    expect(problem("Revenue rose in April 2026")).toBeDefined();
    expect(problem("Revenue rose and refund rate fell in April 2026")).toBeDefined();
  });

  it("a period the finding is not about is refused", () => {
    expect(problem("Revenue fell in June 2026", both.slice(0, 1))).toBeDefined();
    expect(problem("Refund rate rose in January 2026")).toBeDefined();
    expect(problem("Revenue fell after March, driven by wholesale")).toBeUndefined();
  });

  it("reads a member's own change behind its size, and no direction from a price or mix effect", () => {
    const more = new Map([
      ...all,
      ["N8", fact("N8", "contribution.v1 revenue 2026-04 by channel:delta:retail", 600, "delta", ["N2", "N1"])] as const,
      ["N9", fact("N9", "contribution.v1 revenue 2026-04 by channel:magnitude:retail", 600, "abs", ["N8"])] as const,
      ["E1", fact("E1", "ratemix.v1 refund_rate 2026-04 by customer:ratemix:rate", -0.2, "ratemix.v1", ["R2", "R1"])] as const,
    ]);
    const at = (text: string) => titleProblem(text, [finding("F1", ["N3", "N9"]), finding("F2", ["R3", "E1"])], { ...ctx, facts: more });
    expect(at("Revenue fell while retail rose")).toBeUndefined();
    expect(at("Retail fell in April")).toBeDefined();
    expect(at("Refund rate rose in April")).toBeUndefined();
  });

  it("uses any word of the measured direction, but not one that states an event", () => {
    expect(problem("Revenue shrank in April")).toBeUndefined();
    expect(problem("Revenue lost in April")).toBeDefined();
    expect(problem("Revenue soared in April", both.slice(0, 1))).toBeDefined();
    expect(problem("Revenue fell in April, driven by refund rate")).toBeDefined();
  });

  it("an event nothing mentions is refused, whatever plain word it resembles", () => {
    expect(problem("Revenue fell after maintenance in April")).toBeDefined();
    expect(problem("Revenue fell after quarantine in April")).toBeDefined();
    expect(problem("Revenue fell again in April after a paused order")).toBeUndefined();
  });

  it("Russian and Uzbek titles are judged, not refused for their language", () => {
    const ru = { ...ctx, defs: [{ id: "revenue", label: "Выручка" }] as unknown as MetricDef[] };
    expect(titleProblem("Выручка упала в апреле", both.slice(0, 1), ru)).toBeUndefined();
    expect(titleProblem("Выручка выросла в апреле", both.slice(0, 1), ru)).toBeDefined();
    const uz = { ...ctx, defs: [{ id: "revenue", label: "Tushum" }] as unknown as MetricDef[] };
    expect(titleProblem("Tushum aprelda kamaydi", both.slice(0, 1), uz)).toBeUndefined();
  });
});
