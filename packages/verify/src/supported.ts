// Whether a title or headline says only what its findings' facts and quotes say (agent-and-verifier §7): every word
// of it is a plain reporting word, a name from the data, a month, the direction of the change, or a word of a quote.
// Anything else (an event, a cause, a competitor) is not supported, and code writes the text instead.
import { placeholders } from "@agentic-analytics/schema";

const PLAIN =
  "a an the of in on at to by from and or with after before since until for its is are was were has had have been no not this that over under between vs versus than as while mostly mainly more less sharply steeply slightly steadily percent point points month quarter week year period level data january february march april may june july august september october november december";
export const FALL_WORDS = "fell fall falls falling dropped drop declined decline decreased decrease down lower";
export const RISE_WORDS = "rose rise rises risen rising grew grow growth increased increase climbed up higher";

/** Words as compared: lower case, long ones by their first four letters ("paused" and "pausing" are one word). */
const stems = (text: string): string[] =>
  (text.toLowerCase().match(/\p{L}+/gu) ?? []).map((w) => (w.length > 4 ? w.slice(0, 4) : w.replace(/(?<=\p{L}{2})s$/u, "")));

/** The words of `text` that nothing in `known` (names, labels, quotes, direction words) accounts for. */
export function unsupportedWords(text: string, known: readonly string[]): string[] {
  const vocabulary = new Set([PLAIN, ...known].flatMap(stems));
  const bare = placeholders(text).reduce((t, id) => t.replaceAll(`{{${id}}}`, " "), text);
  return stems(bare).filter((w) => !vocabulary.has(w));
}
