// The words for a fall and a rise (EN, RU, UZ), once: the direction rules (meaning.ts, title-check.ts), the sign rule
// (FALL_BY, in verify.ts) are all built from these lists.

const FALL =
  "fell fall falls falling drop drops dropped dropping decline declines declined declining decrease decreases decreased decreasing shrank shrunk plunged plummeted slumped slid sank tumbled slipped dipped contracted cut reduced reduces reducing lowered trimmed";
const RISE =
  "rose rise rises risen rising grew grow grows grown growing growth increase increases increased increasing climbed climbing jumped jump surged soared spiked gained expanded improved improves improving raised lifted boosted added рост роста росте ростом растет растёт растут";
/** Words that take any ending ("упала", "снизилась"). */
const FALL_STEMS = "упал паден сниз сниж сократ сокращ уменьш";
const RISE_STEMS = "вырос увелич повыс подня возрос возрас";
const FALL_UZ = "kamaydi kamaygan tushdi pasaydi pasaygan";
const RISE_UZ = "oshdi oshgan ortdi ortgan o'sdi o'sgan ko'paydi ko'paygan";

const either = (words: string, stems: string): string => [...words.split(" "), ...stems.split(" ").map((s) => `${s}\\p{L}*`)].join("|");
/** A whole word, and not half of one: "start-up" and "follow-up" state no rise. */
const word = (list: string) => `(?<![\\p{L}-])(?:${list})(?![\\p{L}-])`;
const DOWN = either(`${FALL} lost down ${FALL_UZ}`, FALL_STEMS);
const UP = either(`${RISE} up ${RISE_UZ}`, RISE_STEMS);
/** "{{N1}} higher", "higher than": but in "higher discounts" the word is about the discounts. */
const compared = (w: string) => `(?<![\\p{L}-])${w}(?![\\p{L}-])(?!\\s+(?!(?:than|by|in|at|on|for|and|to|from)\\s)\\p{L})`;
const DIRECTION = new RegExp(`(?<down>${word(DOWN)}|${compared("lower")})|${word(UP)}|${compared("higher")}`, "giu");

/** Where "up" and "down" are half of a verb ("made up", "ended up"), and events that are not the number beside them. */
const NOT_A_DIRECTION =
  /\b(?:made|make|makes|ended|ends|set|start|started|follow|followed|sign|signed|back|backed|opened|picked|add|adds|added|summed) up\b|\b(?:broken|breaks?|broke|closed|shut) down\b|\b(?:price|cost)s?[ -](?:increase|rise|cut|drop)s?\b/giu;

/** Every spelling of the Uzbek and English apostrophe as one. */
export const plainApostrophes = (text: string): string => text.replace(/[‘’ʻʼ`]/g, "'");

export interface Direction {
  readonly sign: 1 | -1;
  readonly start: number;
  readonly end: number;
}

/** The words of a text that state a rise or a fall, in order. */
export function directionWords(text: string): Direction[] {
  // Blanked at the same length, so positions hold.
  const plain = plainApostrophes(text).replace(NOT_A_DIRECTION, (m) => " ".repeat(m.length));
  return [...plain.matchAll(DIRECTION)].map((m) => ({ sign: m.groups?.down ? -1 : 1, start: m.index, end: m.index + m[0].length }));
}

/** "fell {{N1}}", "a drop of {{N1}}", "упала на {{N1}}": the number after a word of decline, which must be a size. */
export const FALL_BY = new RegExp(
  `${word(either(`${FALL} lost ${FALL_UZ}`, FALL_STEMS))}(?:\\s+\\p{L}+){0,3}\\s+(?:by\\s+|на\\s+)?\\{\\{(N\\d+)\\}\\}`,
  "giu",
);
