// V6's lexicon (agent-and-verifier §7): causal wording in EN/RU/UZ and the correlational rewrites that replace it.
import { QUOTED } from "@agentic-analytics/schema";

const CAUSAL: readonly [RegExp, string][] = [
  [/\bwas caused by\b/gi, "coincided with"],
  [/\bwere caused by\b/gi, "coincided with"],
  [/\bcaused by\b/gi, "coinciding with"],
  [/\bcaused\b/gi, "coincided with"],
  [/\bcauses\b/gi, "coincides with"],
  [/\bas a result of\b/gi, "alongside"],
  [/\bresulted in\b/gi, "was followed by"],
  [/\bdue to\b/gi, "alongside"],
  [/\bbecause of\b/gi, "around the time of"],
  [/\bled to\b/gi, "was followed by"],
  [/\bleads to\b/gi, "is followed by"],
  [/\bstemmed from\b/gi, "followed"],
  [/\bstems from\b/gi, "follows"],
  [/\b(?:was|were|is|are) driven by\b/gi, "moved with"],
  [/\bdriven by\b/gi, "alongside"],
  [/\bdrove\b/gi, "coincided with"],
  [/\bdrives\b/gi, "coincides with"],
  [/\btriggered\b/gi, "preceded"],
  [/\btriggers\b/gi, "precedes"],
  [/\bbecause\b/gi, "around the time"],
  [/\bon the back of\b/gi, "alongside"],
  [/\bthanks to\b/gi, "alongside"],
  [/\bowing to\b/gi, "alongside"],
  [/\bon account of\b/gi, "alongside"],
  [/\bas a consequence of\b/gi, "alongside"],
  [/\b(?:prompted|sparked|fuell?ed)\b/gi, "preceded"],
  [/из-за/gi, "одновременно с"],
  [/благодаря/gi, "одновременно с"],
  [/стал[оаи]? причиной/gi, "совпало с"],
  [/повлекл[оаи]?/gi, "совпало с"],
  [/привел[оаи]? к/gi, "совпало с"],
  [/вызван[оаы]?/gi, "совпало с"],
  [/по причине/gi, "одновременно с"],
  [/в результате/gi, "одновременно с"],
  [/\bsababli\b/gi, "bilan bir vaqtda"],
  [/\btufayli\b/gi, "bilan bir vaqtda"],
  [/\bolib keldi\b/gi, "bilan bir vaqtga to'g'ri keldi"],
  [/\bsabab bo'ldi\b/gi, "bilan bir vaqtda bo'ldi"],
  [/\bnatijasida\b/gi, "bilan bir vaqtda"],
];

/** Quotations are someone else's words: causal wording inside them is neither judged nor rewritten. */
const QUOTATION = new RegExp(`(${QUOTED.source})`);

/** Applies `f` to the text outside quotations. */
const outside = (text: string, f: (part: string) => string): string =>
  text
    .split(QUOTATION)
    .map((part, i) => (i % 2 ? part : f(part)))
    .join("");

export function isCausal(text: string): boolean {
  const parts = text.split(QUOTATION).filter((_, i) => i % 2 === 0);
  return CAUSAL.some(([re]) =>
    parts.some((part) => {
      re.lastIndex = 0;
      return re.test(part);
    }),
  );
}

export function rewriteCorrelational(text: string): string {
  return outside(text, (part) => CAUSAL.reduce((t, [re, to]) => t.replace(re, to), part));
}
