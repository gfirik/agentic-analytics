// The one list of month names (EN, RU, UZ in Latin and Cyrillic, short and long; full names in seven more), shared by the header detector here
// and by date parsing in the profile, and what a column header says about its period.

const MONTHS: readonly (readonly string[])[] = [
  ["jan", "january", "янв", "январь", "января", "yanvar", "yan"],
  ["feb", "february", "фев", "февр", "февраль", "февраля", "феврал", "fevral", "fev"],
  ["mar", "march", "мар", "март", "марта", "mart"],
  ["apr", "april", "апр", "апрель", "апреля", "апрел", "aprel"],
  ["may", "май", "мая"],
  ["jun", "june", "июн", "июнь", "июня", "iyun"],
  ["jul", "july", "июл", "июль", "июля", "iyul"],
  ["aug", "august", "авг", "август", "августа", "avgust", "avg"],
  ["sep", "sept", "september", "сен", "сент", "сентябрь", "сентября", "сентябр", "sentyabr", "sentabr", "sen"],
  ["oct", "october", "окт", "октябрь", "октября", "октябр", "oktyabr", "oktabr", "okt"],
  ["nov", "november", "ноя", "нояб", "ноябрь", "ноября", "ноябр", "noyabr", "noy"],
  ["dec", "december", "дек", "декабрь", "декабря", "декабр", "dekabr", "dek"],
];

/**
 * Full names in other languages real exports come in: Indonesian, Spanish, Portuguese, French, German, Italian, Turkish.
 * No short forms: "out" and "set" mean other things in a header.
 */
const OTHER_LANGUAGES: readonly string[] = [
  "januari enero janeiro janvier januar gennaio ocak",
  "februari febrero fevereiro février fevrier februar febbraio şubat subat",
  "maret marzo março mars märz maerz",
  "abril avril aprile nisan",
  "mei mayo maio mai maggio mayıs mayis",
  "juni junio junho juin giugno haziran",
  "juli julio julho juillet luglio temmuz",
  "agustus agosto août aout ağustos agustos",
  "septiembre setembro septembre settembre eylül eylul",
  "oktober octubre outubro octobre ottobre ekim",
  "noviembre novembro novembre kasım kasim",
  "desember diciembre dezembro décembre decembre dezember dicembre aralık aralik",
];

const BY_NAME: ReadonlyMap<string, number> = new Map(MONTHS.flatMap((forms, i) => forms.map((f) => [f, i + 1] as const)));
const BY_ANY_NAME: ReadonlyMap<string, number> = new Map([
  ...OTHER_LANGUAGES.flatMap((forms, i) => forms.split(" ").map((f) => [f, i + 1] as const)),
  ...BY_NAME,
]);

/** Spellings only Uzbek uses: beside one of these, "avg" is August; elsewhere it may well mean "average". */
const UZBEK_ONLY = new Set(
  "yanvar yan fevral fev mart aprel iyun iyul avgust sentyabr sentabr sen oktyabr oktabr okt noyabr noy dekabr dek".split(" "),
);

/** 1–12 for a month name in EN/RU/UZ (full, genitive or abbreviated), else undefined. */
export function monthNumber(word: string): number | undefined {
  return BY_NAME.get(word.toLowerCase().replace(/[.,]$/, ""));
}

/** The same in every language of the lists: for cells and headers that must be months, not for words in a sentence. */
export function anyMonthNumber(word: string): number | undefined {
  return BY_ANY_NAME.get(word.toLowerCase().replace(/[.,]$/, ""));
}

export interface PeriodLabel {
  readonly month?: number;
  readonly quarter?: number;
  readonly year?: number;
  /** The month word as written, lower-cased (absent for numeric labels). */
  readonly word?: string;
}

export const isUzbekMonth = (word: string): boolean => UZBEK_ONLY.has(word);

/** A two-digit year, read as POSIX `%y` does: 69–99 are 1969–1999, 00–68 are 2000–2068. */
export const century = (yy: number): number => (yy >= 69 ? 1900 + yy : 2000 + yy);

const ISO_MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const MONTH_YEAR = /^(0[1-9]|1[0-2])[./](\d{4})$/;
const QUARTER = /^q([1-4])(?:[\s.'’-]*(\d{4}))?$/;
/** "Jan 2026", "янв.26", "Jan-26", "январь 2026 г.": a two-digit year needs a mark, so "Mar 15" stays a day. */
const WORD_YEAR = /^(\p{L}+)\.?(?:(?:\s*[.'’/-]\s*(\d{2}|\d{4}))|(?:\s+(\d{4})))?(?:\s*(?:г|год|yil)\.?)?$/u;
/** "2026 Jan", "2026 yil yanvar". */
const YEAR_WORD = /^(\d{4})(?:\s*(?:г|год|yil)\.?)?[\s.'’/-]+(\p{L}+)\.?$/u;

/** What a header says when the whole of it names a month or a quarter, else undefined. */
export function periodLabel(text: string): PeriodLabel | undefined {
  const s = text.trim().toLowerCase();
  let m = ISO_MONTH.exec(s);
  if (m) return { year: Number(m[1]), month: Number(m[2]) };
  m = MONTH_YEAR.exec(s);
  if (m) return { year: Number(m[2]), month: Number(m[1]) };
  m = QUARTER.exec(s);
  if (m) return { quarter: Number(m[1]), ...(m[2] ? { year: Number(m[2]) } : {}) };
  m = YEAR_WORD.exec(s);
  const [word, year] = m ? [m[2], m[1]] : ((w) => [w?.[1], w?.[2] ?? w?.[3]])(WORD_YEAR.exec(s));
  const month = word ? BY_ANY_NAME.get(word) : undefined;
  if (!month || !word) return undefined;
  return { month, word, ...(year ? { year: year.length === 2 ? century(Number(year)) : Number(year) } : {}) };
}
