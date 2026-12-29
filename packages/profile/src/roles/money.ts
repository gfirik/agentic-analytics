// Whether a header names money, which makes its column's type currency. The words are the synonym list's own
// (semantics §2.3), so the two can't drift apart.
import { headerTokens, stemTokens } from "./header.ts";
import { SYNONYMS } from "./synonyms.ts";

/** Words inside a header ("amount_mln", "price per unit") that name money wherever they stand. */
const ANYWHERE = /amount|revenue|sales|price|cost|sum\b|turnover|выручка|сумма|цена|стоимость|оборот|tushum|narx|summa/i;
/** Synonyms that don't say money by themselves: "total", "value" and "rate" head counts and ratios too. */
const NOT_MONEY = new Set(["total", "value", "rate", "adr"]);

/** "Sales date", "Дата оплаты": the header names a day, whatever else it mentions. */
const NAMES_A_DATE = /^\s*(?:date|дата)(?!\p{L})|(?<!\p{L})(?:date|дата|sana|sanasi)\s*$/iu;

const PHRASES: readonly string[] = (["amount", "unit_price", "unit_cost", "cost_amount"] as const)
  .flatMap((role) => SYNONYMS.get(role) ?? [])
  .filter((p) => !NOT_MONEY.has(p));

export function isMoneyHeader(label: string): boolean {
  // Multi-row headers read "Sales / Orders": the leaf names the quantity, so judge money by the leaf.
  const leaf = label.split(" / ").at(-1) ?? label;
  if (NAMES_A_DATE.test(leaf)) return false;
  if (ANYWHERE.test(leaf)) return true;
  const words = ` ${stemTokens(headerTokens(leaf)).join(" ")}`;
  return PHRASES.some((p) => words.endsWith(` ${p}`));
}
