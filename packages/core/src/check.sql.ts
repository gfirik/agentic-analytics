// What the check step and the "is it plain" rule read from a job's tables.
import { ident, type Sql } from "@agentic-analytics/store";

const q = (name: string) => ident(name).quoted;

/** The product of two columns, to be summed. */
export const product = (a: string, b: string): string => `${q(a)} * ${q(b)}`;

/** One scan for every sum (`s0`, `s1`, …). The expressions are quoted names, or a `product` of two. */
export const sums = (table: string, expressions: readonly string[]): Sql => ({
  text: `SELECT ${expressions.map((e, i) => `CAST(sum(${e}) AS DOUBLE) AS s${i}`).join(", ")} FROM ${q(table)} WHERE NOT _is_total`,
  params: [],
});

/** What was counted from each file of a table made of several. */
export const totalPerMember = (union: string, amount: string): Sql => ({
  text: `SELECT _member AS id, CAST(sum(${q(amount)}) AS DOUBLE) AS total FROM ${q(union)} WHERE NOT _is_total GROUP BY _member`,
  params: [],
});

/** Rows, those with no date or amount, those where quantity × price gives the amount (all, without the two), and the total. */
export const moneyFits = (
  table: string,
  date: string,
  amount: string,
  parts?: { readonly quantity: string; readonly price: string },
): Sql => {
  const fits = parts
    ? `CAST(count(*) FILTER (WHERE abs(${product(parts.quantity, parts.price)} - ${q(amount)}) <= greatest(0.01, abs(${q(amount)}) * 0.005)) AS INTEGER)`
    : "CAST(count(*) AS INTEGER)";
  return {
    text: `SELECT CAST(count(*) AS INTEGER) AS n, CAST(count(*) FILTER (WHERE ${q(date)} IS NULL OR ${q(amount)} IS NULL) AS INTEGER) AS blank,
      ${fits} AS fits, CAST(sum(${q(amount)}) AS DOUBLE) AS total FROM ${q(table)} WHERE NOT _is_total`,
    params: [],
  };
};
