// Whether every word of a title or headline is one its findings can back (agent-and-verifier §7): a plain reporting
// word, a name from the data, a month, the direction of the change, or a word of a quote. Anything else (an event, a
// cause, a competitor) is not supported, and code writes the text instead.
import { placeholders } from "@agentic-analytics/schema";
import { plainApostrophes } from "./directions.ts";

const PLAIN =
  "a an the of in on at to by from and or with after before since until for during following its is are was were has had have been be no not this that over under between across against versus vs than as while again still also overall total whole all most mostly mainly more less about around almost nearly sharp sharply steep steeply slight slightly steady steadily strong strongly but despite although though however whereas monthly quarterly weekly yearly annual daily q largest biggest driven led percent point points month quarter half week year period level data january february march april may june july august september october november december " +
  "и а но хотя однако в во на по из от до с со к за для о об после перед при около не это был была было были более менее в основном месяц месяце месяца квартал квартале квартала год году года " +
  "va lekin ammo bilan uchun dan ga oyida oyi yilda yili chorakda chorak keyin asosan";
/** Russian and Uzbek months, which take endings. */
const MONTHS_RU_UZ =
  "январь февраль март апрель май мая мае июнь июня июне июль июля июле август сентябрь октябрь ноябрь декабрь yanvar fevral mart martda aprel may mayda iyun iyul avgust sentyabr oktyabr noyabr dekabr";

export const wordsOf = (text: string): string[] =>
  (
    plainApostrophes(text)
      .toLowerCase()
      .match(/\p{L}[\p{L}']*/gu) ?? []
  ).map((w) => w.replace(/'s?$/u, "").replace(/(?<=\p{L}{2})s$/u, ""));

/** Two forms of one word: long words that differ only in a short ending ("paused" and "pausing", "апрель" and "апреле"). */
export function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const short = Math.min(a.length, b.length);
  if (short <= 4) return false;
  let i = 0;
  while (i < short && a[i] === b[i]) i++;
  return i >= Math.max(4, short - 2) && Math.max(a.length, b.length) - i <= 4;
}

const PLAIN_WORDS: ReadonlySet<string> = new Set(wordsOf(PLAIN));

/** The words of `text` that nothing in `known` (names, labels, quotes, direction words) accounts for. */
export function unsupportedWords(text: string, known: readonly string[]): string[] {
  const vocabulary = [...new Set([MONTHS_RU_UZ, ...known].flatMap(wordsOf))];
  const bare = placeholders(text).reduce((t, id) => t.replaceAll(`{{${id}}}`, " "), text);
  // A plain word stands only for itself: "quarter" does not let "quarantine" through.
  return wordsOf(bare).filter((w) => !PLAIN_WORDS.has(w) && !vocabulary.some((v) => sameWord(w, v)));
}
