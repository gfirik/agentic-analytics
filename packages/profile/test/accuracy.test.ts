// Numbers, headers and totals that used to be read wrong without a word (ingestion spec §5–6, semantics §2.3).
import { ingest } from "@agentic-analytics/ingest";
import { Workspace } from "@agentic-analytics/store";
import { describe, expect, it } from "vitest";
import { profileJob } from "../src/index.ts";

async function profile(text: string, name = "a.csv") {
  const ws = await Workspace.open();
  try {
    return await profileJob(ws, await ingest([{ name, bytes: new TextEncoder().encode(text) }]), { today: "2026-07-05" });
  } finally {
    ws.close();
  }
}
const table = (header: string[], rows: (string | number)[][]) => [header, ...rows].map((r) => r.join(";")).join("\n");
const days = ["05.01.2026", "05.02.2026", "05.03.2026", "05.04.2026", "05.05.2026"];
type Summary = Awaited<ReturnType<typeof profile>>;
const column = (s: Summary, label: string) => s.tables[0]?.columns.find((c) => c.label === label);
const roles = (s: Summary) => Object.fromEntries(s.semantics.roles[0]?.columns.map((c) => [c.label, c.role]) ?? []);
const issues = (s: Summary, kind: string) => s.issues.filter((i) => i.kind === kind);

describe("three digits after one separator", () => {
  const qty = async (quantities: string[], amounts: string[] = ["10", "20", "30", "40", "50"]) => {
    const s = await profile(
      table(
        ["Дата", "Кол-во", "Сумма"],
        days.map((d, i) => [d, quantities[i] ?? "", amounts[i] ?? ""]),
      ),
    );
    const c = column(s, "Кол-во");
    return { min: Number(c?.min_value), max: Number(c?.max_value), flagged: issues(s, "ambiguous_number").length };
  };
  const q = ["1,000", "2,000", "12,000", "3,000", "4,000"];

  it("reads them as decimals when the file's other columns write comma decimals", async () => {
    expect(await qty(q, ["10,50", "20,00", "30,25", "40,00", "50,00"])).toEqual({ min: 1, max: 12, flagged: 0 });
  });

  it("reads 0,500 as a half: a thousands group never starts with zero", async () => {
    expect(await qty(["0,500", "1,500", "2,000", "3,000", "4,000"])).toEqual({ min: 0.5, max: 4, flagged: 0 });
  });

  it("says so when nothing in the file decides", async () => {
    expect(await qty(q)).toEqual({ min: 1000, max: 12000, flagged: 1 });
  });

  it("does not flag ordinary thousands grouping", async () => {
    expect((await qty(["950", "1,250", "12,000", "875", "2,400"])).flagged).toBe(0);
    expect((await qty(["1", "2", "3", "4", "5"], ["$12,345", "$5,000", "$9,120", "$1,000", "$7,450"])).flagged).toBe(0);
  });
});

describe("long digit strings", () => {
  it("are identifiers, and the job does not overflow", async () => {
    const s = await profile(
      table(
        ["Дата", "Счет", "Сумма"],
        days.map((d, i) => [d, `2020800090012345600${i}`, 10]),
      ),
    );
    expect(column(s, "Счет")?.type).toBe("id");
  });
});

describe("amount headers", () => {
  const amountRole = async (header: string) => {
    const s = await profile(
      table(
        ["Дата", "Контрагент", header],
        days.map((d, i) => [d, `c${i % 2}`, 1000 + i * 7]),
      ),
    );
    return roles(s)[header];
  };

  it.each([
    "Стоимость с НДС",
    "Сумма с НДС",
    "Сумма без НДС",
    "Amount incl VAT",
    "Amount excl. VAT",
    "Сумма, сум",
    "Сумма реализации",
    "Продажи",
    "Стоимость",
    "Реализация",
    "Summa QQS bilan",
    "Sotuv summasi",
    "Выручка за месяц",
  ])("%s is the amount", async (h) => expect(await amountRole(h)).toBe("amount"));

  it.each([
    ["Сумма НДС", "tax"],
    ["Сумма скидки", "discount"],
    ["Закупочная стоимость", "cost_amount"],
    ["Остаточная стоимость", "measure"],
    ["Стоимость доставки", "measure"],
  ])("%s is not revenue (%s)", async (h, role) => expect(await amountRole(h as string)).toBe(role));

  it("reads the supplier's words for customer and date", async () => {
    const s = await profile(
      table(
        ["Дата отгрузки", "Торговая точка", "Сумма"],
        days.map((d, i) => [d, `c${i % 2}`, 10 + i]),
      ),
    );
    expect(roles(s)).toMatchObject({ "Дата отгрузки": "transaction_date", "Торговая точка": "customer" });
  });

  it("does not read a money column in a month-named header as dates", async () => {
    const s = await profile(
      table(
        ["Дата", "Филиал", "Выручка за месяц"],
        days.map((d, i) => [d, "a", 30000 + i * 777]),
      ),
    );
    expect(column(s, "Выручка за месяц")?.type).toBe("currency");
  });

  it("reads a date written with г.", async () => {
    const s = await profile(
      table(
        ["Дата", "Сумма"],
        days.map((d) => [`${d} г.`, 10]),
      ),
    );
    expect(column(s, "Дата")?.type).toBe("date");
  });

  it("reads month text in a date column", async () => {
    for (const m of [
      ["01.2026", "02.2026", "10.2026"],
      ["янв.26", "февр.26", "окт.26"],
      ["2026 yil yanvar", "2026 yil fevral", "2026 yil oktabr"],
    ]) {
      const s = await profile(
        table(
          ["Месяц", "Сумма"],
          m.map((x, i) => [x, 10 + i]),
        ),
      );
      expect([column(s, "Месяц")?.min_value, column(s, "Месяц")?.max_value]).toEqual(["2026-01-01", "2026-10-01"]);
    }
  });
});

describe("the file's own total row", () => {
  const rows = days.map((d, i) => [d, `c${i}`, 100]);
  const check = async (totals: (string | number)[][]) =>
    issues(await profile(table(["Дата", "Клиент", "Сумма"], [...rows, ...totals])), "total_mismatch");

  it("is quiet when it adds up, with or without a tax line under it", async () => {
    expect(await check([["", "Итого", 500]])).toEqual([]);
    expect(
      await check([
        ["", "Итого", 500],
        ["", "Всего с НДС", 560],
      ]),
    ).toEqual([]);
  });

  it("raises an issue with both numbers when the rows don't add up to it", async () => {
    expect(await check([["", "Итого", 620]])).toEqual([
      expect.objectContaining({ column_name: "summa", rows: [7], details: { file_total: 620, rows_sum: 500 } }),
    ]);
  });

  it("checks each month of a months-across table", async () => {
    const s = await profile(
      table(
        ["Клиент", "Jan 2026", "Feb 2026", "Mar 2026"],
        [
          ["a", 1, 2, 3],
          ["b", 4, 5, 6],
          ["c", 7, 8, 9],
          ["Итого", 12, 16, 18],
        ],
      ),
    );
    expect(issues(s, "total_mismatch")).toEqual([
      expect.objectContaining({ details: { file_total: 16, rows_sum: 15, period: "2026-02-01" } }),
    ]);
  });
});

describe("months-across tables", () => {
  it("do not report the total column's text as unreadable values, and name a left-out column", async () => {
    const s = await profile(
      table(
        ["Клиент", "Jan 2026", "Feb 2026", "Mar 2026", "Итого", "Примечание"],
        [
          ["a", 1, 2, 3, 6, "x"],
          ["b", 4, 5, 6, 15, "y"],
          ["c", 7, 8, 9, 24, "z"],
        ],
      ),
    );
    expect(issues(s, "unparseable_value")).toEqual([]);
    expect(issues(s, "column_left_out").map((i) => [i.column_name, (i.details as { column: string }).column])).toEqual([
      ["itogo", "Итого"],
      ["primechanie", "Примечание"],
    ]);
    expect(s.tables[0]?.transposed).toBe(true);
  });
});
