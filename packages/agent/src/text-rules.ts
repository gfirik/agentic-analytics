// Rules for text a model writes or reads, shared by the agent's output schemas and the verifier: the numeral rule, the
// causal-grade order, and data names kept from reading as fact placeholders (agent-and-verifier §5, §7).
import { type Claim, findFreeNumerals } from "@agentic-analytics/schema";

export const noNumerals = (s: string): boolean => findFreeNumerals(s).length === 0;

export const NUMERALS =
  "write numbers only as {{N…}} fact placeholders; no other digits except dates (2026-04, March 2026, 2025-Q4; never a bare year) and quoted source text";

/** Causal grades, weakest first (§5). */
export const GRADE_RANK: Readonly<Record<NonNullable<Claim["causal_grade"]>, number>> = {
  observed: 0,
  correlated: 1,
  document_supported: 2,
  intervention_supported: 3,
};

/**
 * Data text with braces that could read as a `{{N…}}` placeholder pulled apart by a zero-width space: a cell such as
 * "Acme {{N1}} Ltd" shows as written and never renders a number.
 */
export const literalBraces = (s: string): string => s.replace(/\{(?=\{)/g, "{\u200b").replace(/\}(?=\})/g, "}\u200b");

/** Data text inside quotation marks; curly quotes inside are flattened so the quoting stays balanced. */
export const q = (s: string | null | undefined): string => `“${flat(String(s ?? "(none)"))}”`;

/** The text as `q` puts it between its quotation marks: what a quoted span is compared with. */
export const flat = (s: string): string => literalBraces(s.replace(/[“”"]/g, "'"));

/** A label as prose, quoted when it carries digits that must not read as free numerals. */
export const label = (s: string): string => (/\d|\{\{/.test(s) ? q(s) : s);
