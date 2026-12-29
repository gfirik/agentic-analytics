// What the sales pack reads as money (analysis-library §8.1, metric-layer §2) and what it masks.
import { ingest } from "@agentic-analytics/ingest";
import { profileJob } from "@agentic-analytics/profile";
import { Workspace } from "@agentic-analytics/store";
import { describe, expect, it } from "vitest";
import { maskSample } from "../src/digest.ts";
import { salesKpiPack } from "../src/index.ts";

async function pack(rows: (string | number)[][]) {
  const ws = await Workspace.open();
  try {
    const bytes = new TextEncoder().encode(rows.map((r) => r.join(";")).join("\n"));
    const summary = await profileJob(ws, await ingest([{ name: "a.csv", bytes }]), { today: "2026-07-05" });
    const p = salesKpiPack(summary);
    const revenue = p.defs.find((d) => d.id === "revenue");
    return { expression: revenue?.expression, filters: revenue?.filters ?? [] };
  } finally {
    ws.close();
  }
}
const days = ["05.01.2026", "05.02.2026", "05.03.2026", "05.04.2026", "05.05.2026", "05.06.2026"];
const tidy = (header: string) => [["Date", "Customer", header], ...days.map((d, i) => [d, `c${i % 2}`, 1000 + i])];
const wide = (label: string, names: string[], ...extra: string[][]) => [
  ...extra,
  [label, "Jan 2026", "Feb 2026", "Mar 2026"],
  ...names.map((n, i) => [n, 10 + i, 20 + i, 30 + i]),
];

describe("whole-number amount columns", () => {
  it.each(["Total", "Tushum", "Savdo", "Amount", "Продажи"])("%s is revenue", async (h) =>
    expect((await pack(tidy(h))).expression).toBeTruthy(),
  );
  it("a column headed only Value is not taken for money", async () => expect((await pack(tidy("Value"))).expression).toBeUndefined());
});

describe("months-across tables", () => {
  const clients = ["Альфа", "Бета", "Гамма"];
  it("are money when the rows are customers", async () => expect((await pack(wide("Клиент", clients))).expression).toBe("value"));
  it.each([
    ["rows are lines of a statement", wide("Показатель", ["Revenue", "Expenses", "Profit"])],
    ["a customer label holds statement lines", wide("Наименование", ["Выручка", "Расходы", "Прибыль"])],
    ["the title says the numbers are quantities", wide("Клиент", clients, ["Показатели: Количество", "", "", ""])],
    ["the rows don't add up to the file's total", [...wide("Клиент", clients), ["Итого", 33, 63, 999]]],
  ])("are not money when %s", async (_, rows) => expect((await pack(rows)).expression).toBeUndefined());
});

describe("returns marked in an operation-type column", () => {
  it.each(["Вид операции", "Operation type", "Статус"])("%s leaves returns out, even outside the five commonest values", async (h) => {
    const kinds = ["Продажа", "Опт", "Розница", "Интернет", "Экспорт", "Возврат"];
    const rows = Array.from({ length: 60 }, (_, i) => [
      days[i % 6] as string,
      `c${i % 7}`,
      100 + i,
      i === 59 ? "Возврат" : (kinds[i % 5] as string),
    ]);
    const { filters } = await pack([["Date", "Customer", "Amount", h], ...rows]);
    expect(filters.join(" ")).toContain("'Возврат'");
  });
});

describe("masking", () => {
  it.each(["иван@почта.рф", "ivan@mail.uz", "Иван <ivan@пример.uz>"])("masks %s", (v) =>
    expect(maskSample(v, "Contact info", 0)).not.toContain("@"),
  );
  it("masks an email in a column whose header doesn't say contact", () => expect(maskSample("иван@почта.рф", "Поле", 0)).toBe("<email>"));
  it("stays fast on a long value without an address", () => {
    const t0 = Date.now();
    maskSample("a".repeat(200_000), "Поле", 0);
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});
