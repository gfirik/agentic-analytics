// The words for a fall and a rise (EN, RU, UZ), once: the direction rules (meaning.ts), the sign rule (text-checks in
// verify.ts) and the titles' vocabulary (supported.ts) are all built from these lists.

const FALL =
  "fell fall falls falling drop drops dropped dropping decline declines declined declining decrease decreases decreased decreasing shrank shrunk";
const RISE =
  "rose rise rises risen rising grew grow grows grown growing growth increase increases increased increasing climbed jumped surged gained";
/** Words that take any ending ("упала", "снизилась"). */
const FALL_STEMS = "упал снизил сократил";
const RISE_STEMS = "вырос увеличил";
const FALL_UZ = "kamaydi tushdi";
const RISE_UZ = "oshdi o'sdi ko'paydi";

const either = (words: string, stems: string): string => [...words.split(" "), ...stems.split(" ").map((s) => `${s}\\p{L}*`)].join("|");
const word = (list: string) => new RegExp(`(?<![\\p{L}])(?:${list})(?![\\p{L}])`, "iu");

export const DOWN = word(either(`${FALL} lost down ${FALL_UZ}`, FALL_STEMS));
export const UP = word(either(`${RISE} up ${RISE_UZ}`, RISE_STEMS));

/** "fell {{N1}}", "a drop of {{N1}}", "упала на {{N1}}": the number after a word of decline, which must be a size. */
export const FALL_BY = new RegExp(
  `(?<![\\p{L}])(?:${either(`${FALL} lost ${FALL_UZ}`, FALL_STEMS)})(?![\\p{L}])(?:\\s+\\p{L}+){0,3}\\s+(?:by\\s+|на\\s+)?\\{\\{(N\\d+)\\}\\}`,
  "giu",
);

/** What a title may say of a change that went down, and of one that went up. "lost" is not here: it states an event. */
export const FALL_WORDS = `${FALL} down lower ${FALL_STEMS} ${FALL_UZ}`;
export const RISE_WORDS = `${RISE} up higher ${RISE_STEMS} ${RISE_UZ}`;
