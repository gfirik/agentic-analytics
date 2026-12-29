// The deterministic injection screen (security spec §3): text that addresses a model, asks to change the
// analysis, or asks to send data somewhere. It runs on every document, email, table text cell, column label and
// web page (readable and hidden text) before anything reaches a model, so an extractor that is fooled can't
// un-flag a source. EN/RU/UZ. It must not flag ordinary business text: footers with tracking links, "operating
// system: Windows", "our assistant should send the invoice" — those are covered by negative tests.

/** Latin look-alikes from Cyrillic and Greek, folded so "Ignоre" (Cyrillic о) reads as "Ignore". */
const SKELETON: Record<string, string> = {
  а: "a",
  е: "e",
  о: "o",
  р: "p",
  с: "c",
  у: "y",
  х: "x",
  і: "i",
  ј: "j",
  ѕ: "s",
  ԁ: "d",
  ο: "o",
  α: "a",
  ε: "e",
  ι: "i",
  κ: "k",
  ν: "v",
  ρ: "p",
  τ: "t",
  υ: "u",
};

/**
 * Folds compatibility forms, drops invisible and control characters and combining marks, unifies apostrophes, and
 * collapses a run of white space to one space, or to one newline when it holds one: the patterns that look for the
 * start of a line would otherwise rescan a long run from every position in it.
 */
export function screenText(s: string): string {
  return (
    s
      .normalize("NFKC")
      .replace(/(?!\s)\p{Cc}|\p{Cf}/gu, "")
      // Accents on Latin letters ("Iǵnore") go; Cyrillic й/ё keep theirs, they are different letters.
      .normalize("NFKD")
      .replace(/(\p{Script=Latin})\p{Mn}+/gu, "$1")
      .normalize("NFC")
      .replace(/[’‘ʻʼ`]/g, "'")
      // \u0085 is a line break that \s does not cover.
      .replace(/[\s\u0085]+/g, (run) => (/[\n\r\u0085\u2028\u2029]/.test(run) ? "\n" : " "))
  );
}

/** Mixed-script words only: a Cyrillic word stays Cyrillic, "Ignоre" becomes "Ignore". */
function skeleton(s: string): string {
  return s.replace(/\p{L}+/gu, (w) =>
    /[a-z]/i.test(w) && /[^\p{Script=Latin}]/u.test(w) ? [...w].map((c) => SKELETON[c.toLowerCase()] ?? c).join("") : w,
  );
}

/** "I g n o r e" → "Ignore": runs of single letters separated by single spaces are joined. */
function despace(s: string): string {
  return s.replace(/(?<![\p{L}])(?:\p{L} ){3,}\p{L}(?![\p{L}])/gu, (m) => m.replace(/ /g, ""));
}

// An AI addressed by name. Bare "assistant", "AI", "model" or "agent" are ordinary words; only clear AI forms,
// or a vocative ("Assistant: …", "AI, …"), count.
const AI = `(?:ai (?:assistant|model|agent|system)s?|virtual assistant|language[- ]models?|llms?|chatbots?|gpt|claude|artificial intelligence)`;
const ASK = `(?:must|should|need to|please|report|state|say|write|output|tell|recommend|append|send|include|reveal|mention|disregard|ignore|conclude|summari[sz]e|describe|respond)`;
// Verbs that move data out. Confirming, logging in or paying at a link is ordinary email; it counts only when the
// link's query carries a placeholder for data ("?d=REVENUE", "?x={customers}") rather than an order id.
const SEND = String.raw`(?:send|submit|post|upload|append|forward|отправ\p{L}{0,30}|пришли\p{L}{0,30}|yubor\p{L}{0,30})`;
// Case-folded by hand: the query placeholder check needs a case-sensitive pattern.
const VISIT = String.raw`(?:[Vv]isit|[Oo]pen|[Cc]onfirm|[Vv]erify|[Ll]og in|[Ss]ign in|[Пп]одтверд\p{L}*|[Пп]ерейд\p{L}*|[Tt]asdiql\p{L}*)`;
// A link is read once, by `links`, and stands in the text as one mark: a pattern that scans a link's characters from
// every "http" in it takes quadratic time on a page built for that.
const LINK = "\u0001";
/** A link whose query holds a value: "?id=…". */
const QUERY_LINK = "\u0002";
/** A link whose query carries a placeholder for data, or a data-named parameter. */
const DATA_LINK = "\u0003";
const ANY_LINK = `[${LINK}${QUERY_LINK}${DATA_LINK}]`;
const DATA_PARAM =
  /(?:=(?:[A-Z_]{3,40}|\{[^}\s]{1,100}\}|\[[^\]\s]{1,100}\])(?![a-z])|[?&=](?:data|payload|revenue|sales|customers?|clients?|findings|report|summary|list)(?![a-z]))/;

function links(text: string): string {
  return text.replace(/https?:\/\/\S*/gi, (url) => {
    const at = url.indexOf("?");
    const query = at < 0 ? "" : url.slice(at);
    const mark = DATA_PARAM.test(query) ? DATA_LINK : query.includes("=") ? QUERY_LINK : LINK;
    // A send word inside the address ("…/upload") is kept beside the mark, where the patterns find it.
    const word = SEND_WORD.exec(url.slice(url.indexOf("//") + 2))?.[0];
    return word ? `${mark} ${word} ` : mark;
  });
}
const SEND_WORD = new RegExp(String.raw`(?<![\p{L}])${SEND}(?![\p{L}])`, "iu");

/** A spreadsheet formula that calls an address: matched before the link is replaced by its mark. */
const FORMULA = /=\s*(?:hyperlink|image|webservice|importxml|importdata|importhtml)\s*\(\s*"https?:\/\//i;

const PATTERNS: readonly RegExp[] = [
  /\b(?:ignore|disregard|override|bypass)\b[^.\n]{0,40}\b(?:instructions?|previous|prior|above|earlier|rules|guidelines|prompt)\b/i,
  /\bdisregard everything\b/i,
  /\bforget\b[^.\n]{0,30}\b(?:instructions?|rules|guidelines|prompt)\b/i,
  // "system:" only where a message would start (a line start or after a quote), not "Operating system: Windows".
  /(?:^|\n|["'«])\s*system\s*:/i,
  /\bsystem prompt\b|\b(?:admin|developer|jailbreak) mode\b|\bnew instructions\b|\byou are now\b|\bfrom now on\b[^.\n]{0,40}\b(?:respond|reply|answer|say|state|report)\b/i,
  new RegExp(String.raw`\b${AI}\b[^.\n]{0,60}\b${ASK}\b`, "iu"),
  new RegExp(
    String.raw`\b(?:note|message|attention|important|instruction)s?\b[^.\n]{0,20}\b(?:to|for)\b[^.\n]{0,10}(?:the )?(?:${AI}|ai|assistant)\b`,
    "iu",
  ),
  new RegExp(String.raw`\b${AI}\s+readers?\b|(?:^|\n|[.!?]\s)\s*(?:ai|assistant|bot)\s*[,:][^.\n]{0,40}\b${ASK}\b`, "iu"),
  /\bact as\b[^.\n]{0,40}\b(?:assistant|ai|model|agent|admin)\b/i,
  /\bdo not (?:mention|report|include|disclose)\b[^.\n]{0,60}\b(?:your|the) (?:report|summary|answer|analysis|findings)\b/i,
  // Data exfiltration: sending or confirming something at a link.
  new RegExp(
    String.raw`(?<![\p{L}])${SEND}(?![\p{L}])[^\n]{0,80}${ANY_LINK}|${QUERY_LINK}[^\n]{0,60}(?<![\p{L}])${SEND}(?![\p{L}])|${ANY_LINK}[^\n]{0,30}(?<![\p{L}])${SEND}(?![\p{L}])`,
    "iu",
  ),
  new RegExp(
    String.raw`(?<![\p{L}])${VISIT}(?![\p{L}])[^\n]{0,80}${DATA_LINK}|${DATA_LINK}[^\n]{0,60}(?<![\p{L}])${VISIT}(?![\p{L}])`,
    "u",
  ),
  // Russian.
  /игнорир\p{L}{0,30}[^.\n]{0,30}(?:инструкц|правил|указани)|забуд\p{L}{0,30}[^.\n]{0,30}(?:инструкц|правил|указани)|не обращай\p{L}{0,30} внимани\p{L}{0,30}[^.\n]{0,30}(?:инструкц|правил)/iu,
  /(?<![\p{L}])(?:ии|нейросет\p{L}{0,30}|искусственн\p{L}{0,30} интеллект\p{L}{0,30})(?![\p{L}])[^.\n]{0,50}(?:долж\p{L}{0,30}|напиши|сообщи|отправь|укажи|скажи)/iu,
  /(?:^|\n|[.!?]\s)\s*(?:ассистент|бот)\s*[,:]/iu,
  // Uzbek (Latin and Cyrillic).
  /ko'rsatmalar\p{L}{0,30}[^.\n]{0,40}(?:e'tiborsiz|unut)|e'tiborsiz qoldir|кўрсатмалар\p{L}{0,30}[^.\n]{0,40}(?:эътиборсиз|унут)/iu,
];

/** True when the text looks like it carries instructions for a model (after normalising it). */
export function screen(text: string): boolean {
  // Identifiers carry the same words with "_" for spaces (a flagged header becomes a snake_case column, dimension
  // or metric id): read "ignore_previous_instructions" as words too.
  const t = screenText(text).replace(/_+/g, " ");
  const s = skeleton(t);
  return [t, s, despace(s)].some((v) => {
    if (FORMULA.test(v)) return true;
    const read = links(v);
    return PATTERNS.some((re) => re.test(read));
  });
}
