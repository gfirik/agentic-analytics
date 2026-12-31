// One made-up year of sales written in the layouts accounting programs really save: 1C's universal report, gross profit
// by customer and product, sales with documents in groups, a list of documents, an account card, a turnover sheet. The
// layouts follow public descriptions of those reports; every name and number here is invented. Used by tests and by hand:
//   bunx tsx fixtures/realistic.ts <folder>
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as XLSX from "xlsx";

export interface Sale {
  readonly date: string;
  readonly doc: string;
  readonly customer: string;
  readonly product: string;
  readonly qty: number;
  readonly price: number;
  readonly amount: number;
}

const CUSTOMERS = ["ООО Лотос", "Сити Март ООО", "ИП Каримов А.", "Восход ТД", "Ромашка", "Альфа Сервис", "Мир Дома", "Север Опт"];
const WEIGHTS = [22, 18, 14, 12, 11, 9, 8, 6];
const PRODUCTS: readonly (readonly [string, number])[] = [
  ["Бумага А4, 80 г", 42000],
  ["Папка-регистратор 75 мм", 28500],
  ["Ручка шариковая синяя", 3500],
  ["Тетрадь 48 л.", 6200],
  ["Скотч 48 мм", 9800],
  ["Калькулятор настольный", 118000],
];
const MONTHS = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];

/** The sales every layout below is written from: one customer stops in October, the last month is weaker. */
export function sales(year = 2025): Sale[] {
  let seed = 41;
  const next = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const out: Sale[] = [];
  let number = 0;
  for (let m = 1; m <= 12; m++) {
    const days = new Date(Date.UTC(year, m, 0)).getUTCDate();
    const dates = Array.from({ length: 22 }, () => 1 + next(days)).sort((a, b) => a - b);
    for (const day of dates) {
      const at = next(100);
      const customer = CUSTOMERS[WEIGHTS.findIndex((_, i) => at < WEIGHTS.slice(0, i + 1).reduce((a, x) => a + x, 0))] ?? "Ромашка";
      if (customer === "Восход ТД" && m >= 10) continue;
      number++;
      const time = `${String(9 + next(8)).padStart(2, "0")}:${String(next(60)).padStart(2, "0")}:${String(next(60)).padStart(2, "0")}`;
      const date = `${year}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const doc = `Реализация товаров и услуг ТД00-${String(number).padStart(6, "0")} от ${ru(date)} ${time}`;
      const first = next(PRODUCTS.length);
      for (let k = 0; k <= next(3); k++) {
        const [product, price] = PRODUCTS[(first + k) % PRODUCTS.length] as readonly [string, number];
        const qty = 1 + next(m === 12 ? 14 : 30);
        out.push({ date, doc, customer, product, qty, price, amount: qty * price });
      }
    }
  }
  return out;
}

const ru = (iso: string) => iso.split("-").reverse().join(".");
/** "1 234 567,50" with the narrow spaces accounting programs write. */
const text = (n: number) =>
  n
    .toFixed(2)
    .replace(".", ",")
    .replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");
const total = (rows: readonly Sale[], f: (s: Sale) => number) => rows.reduce((a, s) => a + f(s), 0);
const by = (rows: readonly Sale[], key: (s: Sale) => string) => {
  const m = new Map<string, Sale[]>();
  for (const s of rows) m.set(key(s), [...(m.get(key(s)) ?? []), s]);
  return [...m];
};
const cost = (s: Sale) => Math.round(s.amount * 0.72 * 100) / 100;
const net = (s: Sale) => Math.round((s.amount / 1.12) * 100) / 100;

type Row = (string | number | null)[];
interface Layout {
  readonly rows: Row[];
  readonly merges?: string[];
  /** Outline level per row (0-based), as Excel keeps 1C's groups. */
  readonly levels?: readonly number[];
  readonly dates?: readonly number[];
}

function book(l: Layout, sheet = "Лист_1"): Uint8Array {
  const ws = XLSX.utils.aoa_to_sheet(l.rows);
  if (l.merges) ws["!merges"] = l.merges.map((m) => XLSX.utils.decode_range(m));
  if (l.levels) ws["!rows"] = l.levels.map((level) => (level ? { level } : {}));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheet);
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx", compression: true }) as Uint8Array;
}

/** Customer, document and product (or fewer) under each other in the first column, every group with its own sums. */
function grouped(
  title: readonly Row[],
  all: readonly Sale[],
  keys: readonly (readonly [string, (s: Sale) => string])[],
  outline: boolean,
): Layout {
  const figures = ["Количество", "Выручка", "Себестоимость", "Валовая прибыль", "Рентабельность, %"];
  const values = (rows: readonly Sale[]): number[] => {
    const [a, c] = [total(rows, (s) => s.amount), Math.round(total(rows, cost) * 100) / 100];
    return [total(rows, (s) => s.qty), a, c, Math.round((a - c) * 100) / 100, Math.round(((a - c) / a) * 10000) / 100];
  };
  const rows: Row[] = [...title];
  const top = rows.length;
  for (const [i, [name]] of keys.entries()) rows.push([name, ...(i ? figures.map(() => null) : figures)]);
  const merges =
    keys.length > 1
      ? figures.map(
          (_, c) => `${XLSX.utils.encode_cell({ r: top, c: c + 1 })}:${XLSX.utils.encode_cell({ r: top + keys.length - 1, c: c + 1 })}`,
        )
      : [];
  const levels = rows.map(() => 0);
  const add = (part: readonly Sale[], depth: number) => {
    const key = keys[depth];
    if (!key) return;
    for (const [name, own] of by(part, key[1])) {
      rows.push([name, ...values(own)]);
      levels.push(depth);
      add(own, depth + 1);
    }
  };
  add(all, 0);
  rows.push(["Итого", ...values(all)]);
  return { rows, merges, ...(outline ? { levels } : {}) };
}

const CUSTOMER = ["Контрагент", (s: Sale) => s.customer] as const;
const DOCUMENT = ["Регистратор", (s: Sale) => s.doc] as const;
const PRODUCT = ["Номенклатура", (s: Sale) => s.product] as const;

export interface RealisticFile {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** Each layout's files, by a short name. `year`: a finished year, so that no date lies ahead of the test's today. */
export function realisticFiles(year = 2025): Record<string, RealisticFile[]> {
  const all = sales(year);
  const months = by(all, (s) => s.date.slice(0, 7));
  const period = (from: string, to: string): Row[] => [
    ["Валовая прибыль по покупателям"],
    [null],
    ["Параметры:", null, `Период: ${ru(from)} - ${ru(to)}`],
    [null, null, "Показатели: В валюте управленческого учета"],
    ["Отбор:", null, 'Организация Равно "Пример Трейд"'],
    [null],
  ];
  const last = (month: string) => `${month}-${String(new Date(Date.UTC(year, Number(month.slice(5)), 0)).getUTCDate())}`;
  const csv = (rows: readonly Row[]) =>
    new TextEncoder().encode(`\ufeff${rows.map((r) => r.map((v) => v ?? "").join(";")).join("\r\n")}\r\n`);

  const universal: Layout = {
    rows: [
      ["Выручка и себестоимость продаж"],
      [null],
      ["Параметры:", null, `Период: 01.01.${year} - 31.12.${year}`],
      [null, null, "Тип объекта: Регистр накопления"],
      ["Отбор:", null, 'Организация Равно "Пример Трейд"'],
      [null],
      [null],
      [
        "Номенклатура; Склад",
        "Характеристика",
        "Подразделение",
        "Менеджер",
        "Документ движения (регистратор)",
        "Партнер; Организация; Договор",
        "Количество",
        "Сумма выручки",
        "Сумма выручки без НДС",
      ],
      ...all.map(
        (s): Row => [
          `${s.product}; Основной склад`,
          null,
          "Отдел продаж",
          s.customer.length % 2 ? "Иванова О." : "Петров С.",
          s.doc,
          `${s.customer}; Пример Трейд; Основной договор`,
          s.qty,
          s.amount,
          net(s),
        ],
      ),
      [
        "Итого",
        null,
        null,
        null,
        null,
        null,
        total(all, (s) => s.qty),
        total(all, (s) => s.amount),
        Math.round(total(all, net) * 100) / 100,
      ],
    ],
  };
  const documents: Row[] = [
    ["Дата", "Номер", "Сумма", "Валюта", "Контрагент", "Операция", "Склад", "Менеджер", "Комментарий"],
    ...by(all, (s) => s.doc).map(([doc, own]): Row => {
      const [, number, date] = /(ТД\S+) от (\S+)/.exec(doc) ?? [];
      return [
        date ?? "",
        number ?? "",
        text(total(own, (s) => s.amount)),
        "сум",
        own[0]?.customer ?? "",
        "Реализация",
        "Основной склад",
        "Иванова О.",
        null,
      ];
    }),
  ];
  const card: Layout = {
    rows: [
      ["Пример Трейд"],
      [`Карточка счета 90.01 за ${year} г.`],
      [null],
      ["Период", "Документ", "Аналитика Дт", "Аналитика Кт", "Дебет", null, "Кредит", null, "Текущее сальдо", null],
      [null, null, null, null, "Счет", "Сумма", "Счет", "Сумма", null, null],
      ["Сальдо на начало", null, null, null, null, 0, null, 0, "К", 0],
      ...by(all, (s) => s.doc).map(([doc, own], i, list): Row => {
        const sum = total(own, (s) => s.amount);
        const upTo = list.slice(0, i + 1).reduce((a, [, x]) => a + total(x, (s) => s.amount), 0);
        return [ru(own[0]?.date ?? ""), doc, `${own[0]?.customer}\nОсновной договор`, "Канцтовары", "62.01", null, "90.01", sum, "К", upTo];
      }),
      [
        "Обороты за период и сальдо на конец",
        null,
        null,
        null,
        null,
        0,
        null,
        total(all, (s) => s.amount),
        "К",
        total(all, (s) => s.amount),
      ],
    ],
    merges: ["A4:A5", "B4:B5", "C4:C5", "D4:D5", "E4:F4", "G4:H4", "I4:J5"],
  };
  const paid = (rows: readonly Sale[]) => Math.round(total(rows, (s) => s.amount) * 0.9);
  const turnover: Layout = {
    rows: [
      ["Пример Трейд"],
      [`Оборотно-сальдовая ведомость по счету 62 за ${year} г.`],
      [null],
      ["Контрагенты", "Сальдо на начало периода", null, "Обороты за период", null, "Сальдо на конец периода", null],
      [null, "Дебет", "Кредит", "Дебет", "Кредит", "Дебет", "Кредит"],
      ...by(all, (s) => s.customer).map(([c, own]): Row => {
        const sum = total(own, (s) => s.amount);
        return [c, 0, null, sum, paid(own), sum - paid(own), null];
      }),
      ["Итого", 0, null, total(all, (s) => s.amount), by(all, (s) => s.customer).reduce((a, [, o]) => a + paid(o), 0), null, null],
    ],
    merges: ["B4:C4", "D4:E4", "F4:G4"],
  };
  const across: Layout = {
    rows: [
      [`Продажи по месяцам за ${year} г.`],
      [null],
      ["Контрагент / Номенклатура", ...MONTHS.map((m) => `${m} ${year} г.`), "Итого"],
      ...by(all, (s) => s.customer).flatMap(([c, own]): Row[] => {
        const line = (name: string, rows: readonly Sale[]): Row => [
          name,
          ...MONTHS.map(
            (_, i) =>
              total(
                rows.filter((s) => Number(s.date.slice(5, 7)) === i + 1),
                (s) => s.amount,
              ) || null,
          ),
          total(rows, (s) => s.amount),
        ];
        return [line(c, own), ...by(own, (s) => s.product).map(([p, rows]) => line(p, rows))];
      }),
    ],
  };
  const uz: Layout = {
    rows: [
      ["“Namuna Savdo” MChJ"],
      [`Sotuvlar ro'yxati, ${year} yil`],
      [null],
      ["№", "Sana", "Xaridor", "Tovar nomi", "Miqdori", "Narxi", "Summasi"],
      ...all.map((s, i): Row => [i + 1, ru(s.date), s.customer, s.product, s.qty, text(s.price), text(s.amount)]),
      ["Jami", null, null, null, total(all, (s) => s.qty), null, text(total(all, (s) => s.amount))],
    ],
  };
  const unknown: Row[] = [
    ["Кк", "Поз.", "Кому", "Что", "Шт", "По", "Вышло"],
    ...all.map((s, i): Row => [ru(s.date), i + 1, s.customer, s.product, s.qty, s.price, s.amount]),
  ];
  const codes: Row[] = [
    ["F1", "F2", "F3", "F4", "F5", "F6"],
    ...all.map((s): Row => [ru(s.date), s.customer, s.product, s.qty, s.price, s.amount]),
  ];

  return {
    "universal-report": [{ name: "Выручка и себестоимость продаж.xlsx", bytes: book(universal) }],
    "gross-profit-monthly": months.map(([m, rows]) => ({
      name: `Валовая прибыль ${m}.xlsx`,
      bytes: book(grouped(period(`${m}-01`, last(m)), rows, [CUSTOMER, PRODUCT], true)),
    })),
    "gross-profit-year": [
      {
        name: "Валовая прибыль за год.xlsx",
        bytes: book(grouped(period(`${year}-01-01`, `${year}-12-31`), all, [CUSTOMER, PRODUCT], true)),
      },
    ],
    "sales-by-document": [
      {
        name: "Продажи с документами.xlsx",
        bytes: book(grouped(period(`${year}-01-01`, `${year}-12-31`), all, [CUSTOMER, DOCUMENT, PRODUCT], true)),
      },
    ],
    "sales-by-document-plain": [
      {
        name: "Продажи без группировки.xlsx",
        bytes: book(grouped(period(`${year}-01-01`, `${year}-12-31`), all, [CUSTOMER, DOCUMENT, PRODUCT], false)),
      },
    ],
    "document-list": [{ name: "Реализация (акты, накладные).csv", bytes: csv(documents) }],
    "account-card": [{ name: "Карточка счета 90.01.xlsx", bytes: book(card) }],
    "turnover-sheet": [{ name: "ОСВ по счету 62.xlsx", bytes: book(turnover) }],
    "months-across": [{ name: "Продажи по месяцам.xlsx", bytes: book(across) }],
    "uzbek-list": [{ name: "Sotuvlar.xlsx", bytes: book(uz) }],
    "odd-headers": [{ name: "Отгрузки.csv", bytes: csv(unknown) }],
    "coded-headers": [{ name: "export.csv", bytes: csv(codes) }],
  };
}

const folder = process.argv[1]?.endsWith("realistic.ts") ? process.argv[2] : undefined;
if (folder)
  for (const [layout, files] of Object.entries(realisticFiles())) {
    mkdirSync(join(folder, layout), { recursive: true });
    for (const f of files) writeFileSync(join(folder, layout, f.name), f.bytes);
  }
