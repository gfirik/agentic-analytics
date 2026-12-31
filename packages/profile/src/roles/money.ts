// Whether a header names money, which makes its column's type currency. The words are the synonym list's own
// (semantics §2.3), so the two can't drift apart.
import { isUnitWord } from "../header-units.ts";
import { headerTokens, stemTokens } from "./header.ts";
import { ID_SUFFIXES, SYNONYMS } from "./synonyms.ts";

/** Words inside a header ("amount_mln", "price per unit") that name money wherever they stand. */
const ANYWHERE = /amount|revenue|sales|price|cost|sum\b|turnover|выручка|сумма|цена|стоимость|оборот|tushum|narx|summa/i;
/** Synonyms that don't say money by themselves: "total", "value" and "rate" head counts and ratios too. */
const NOT_MONEY = new Set(["total", "value", "rate", "adr"]);

/** "Sales date", "Дата оплаты": the header names a day, whatever else it mentions. */
const NAMES_A_DATE = /^\s*(?:date|дата)(?!\p{L})|(?<!\p{L})(?:date|дата|sana|sanasi)\s*$/iu;

const PHRASES: readonly string[] = (["amount", "unit_price", "unit_cost", "cost_amount"] as const)
  .flatMap((role) => SYNONYMS.get(role) ?? [])
  .filter((p) => !NOT_MONEY.has(p));

const SALES_WORDS = new Set(["sales", "sold", "terjual"]);
const COUNTED_IN = new Set("unit units qty quantity volume pieces pcs cases boxes kg tons tonnes litres liters".split(" "));
/** Money, a share of it, or something else said of the units sold. */
const NOT_UNITS =
  /^(?:prices?|costs?|revenues?|amounts?|values?|per|profits?|margins?|discounts?|tax|vat|turnover|income|commissions?|refunds?|returned|returns?|rank|ranking|share)$/;
/** Currencies beyond the ones `isUnitWord` knows, as codes and words. */
const CURRENCIES =
  /^(?:idr|rp|try|tl|brl|inr|rs|jpy|chf|cad|aud|mxn|pln|sek|nok|dkk|aed|kgs|tjs|uah|dollars?|euros?|rupiah|rupees?|liras?|reais|real|pesos?|pounds?|som|sum|tenge)$/;
/** Last year's figure, a difference, a plan, a running total: not what was sold in the row. */
const COMPARED = new Set(
  "previous prev prior last ly yoy difference diff change growth percentage percent pct target plan budget forecast goal quota ytd mtd qtd cumulative cum running average avg".split(
    " ",
  ),
);

/** "Unit sales", "Sales volume", "sales_kg": sales counted in units or weight. `own` is false for a comparison of them. */
export function salesInUnits(label: string): { readonly own: boolean } | undefined {
  const words = headerTokens(label);
  if (!words.some((w) => SALES_WORDS.has(w)) || !words.some((w) => COUNTED_IN.has(w))) return undefined;
  // A "Sales unit" is a department. "Unit sales (EUR)", "Sales volume $", "sales volume mln": the header states money.
  if (
    /\p{Sc}/u.test(label) ||
    words.some((w) => isUnitWord(w) || NOT_UNITS.test(w) || CURRENCIES.test(w)) ||
    ID_SUFFIXES.has(words.at(-1) ?? "") ||
    words.join(" ") === "sales unit"
  )
    return undefined;
  return { own: !words.some((w) => COMPARED.has(w)) };
}

/** "Total", "Итого": money when something else in the table says so; by itself it heads counts too. */
export function isTotalHeader(label: string): boolean {
  const words = stemTokens(headerTokens(label.split(" / ").at(-1) ?? label));
  return /^(?:total|totals|value|итого|всего|jami)$/.test(words.at(-1) ?? "") && !words.some((w) => COUNTED_IN.has(w) || NOT_A_SUM.test(w));
}
const NOT_A_SUM = /^(?:rows?|lines?|orders?|items?|count|number|кол|количество|штук|шт|вес|weight|soni)$/;

export function isMoneyHeader(label: string): boolean {
  // Multi-row headers read "Sales / Orders": the leaf names the quantity, so judge money by the leaf.
  const leaf = label.split(" / ").at(-1) ?? label;
  if (NAMES_A_DATE.test(leaf) || salesInUnits(leaf)) return false;
  if (ANYWHERE.test(leaf)) return true;
  const words = ` ${stemTokens(headerTokens(leaf)).join(" ")}`;
  return PHRASES.some((p) => words.endsWith(` ${p}`));
}
