// Locale-aware number parsing (ingestion spec §6): "1 234,56", "1,234.56", "1.234,56", "(12)", "12%",
// with currency symbols or codes. The decimal separator is decided per column, by majority evidence. Shared by the
// wide-sheet reader here (which rows add up to which) and the profile (what a column holds), so both read one value alike.

export type DecimalSeparator = "." | ",";

export interface ParsedNumber {
  readonly value: number;
  readonly percent: boolean;
  readonly currency?: string;
}

/** Currency symbols and codes → ISO 4217 (spec §6: `$`, `€`, `£`, `сум`, `UZS`, `so'm`, `₽`, …). */
const CURRENCY_TOKENS: readonly [RegExp, string][] = [
  [/US\$|\$/, "USD"],
  [/€/, "EUR"],
  [/£/, "GBP"],
  [/₽|руб\.?/i, "RUB"],
  [/сум|сўм|so['’‘`ʻ]?m\b/i, "UZS"],
  [/\b(USD|EUR|GBP|RUB|UZS|KZT|CNY|TRY)\b/i, ""],
];

export function detectCurrency(raw: string): string | undefined {
  for (const [re, code] of CURRENCY_TOKENS) {
    const m = re.exec(raw);
    if (m) return code || m[0].toUpperCase();
  }
  return undefined;
}

/**
 * Evidence for the decimal separator in one value. With both separators present the last one is the decimal
 * ("1.234,56", "1,234.56"); a repeated separator is a thousands separator ("1.234.567"); a single separator
 * followed by exactly three digits ("1,234") is ambiguous and gives no evidence, unless the number starts with a zero
 * ("0,500") or its thousands are already set off by spaces ("1 234,000"): then it is the decimal one.
 */
export function decimalEvidence(raw: string): DecimalSeparator | undefined {
  // "Smith, John" and "5 kg, green" are not numbers, whatever marks they hold.
  if (!parseNumber(raw, ".") && !parseNumber(raw, ",")) return undefined;
  const s = raw.replace(/[^\d.,]/g, "");
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) return lastComma > lastDot ? "," : ".";
  const sep = lastComma >= 0 ? "," : lastDot >= 0 ? "." : undefined;
  if (!sep) return undefined;
  const parts = s.split(sep);
  // Thousands groups are three digits each; "05.01.2026" is not a number.
  if (parts.length > 2) return parts.slice(1).every((p) => p.length === 3) ? (sep === "," ? "." : ",") : undefined;
  if ((parts[1] ?? "").length !== 3) return sep;
  return parts[0] === "0" || /\d[\s\u00a0\u202f']\d{3}[.,]/.test(raw) ? sep : undefined;
}

/** The separator most values give evidence for, or undefined when none does or both are equally often. */
export function decimalMajority(samples: readonly string[]): DecimalSeparator | undefined {
  let comma = 0;
  let dot = 0;
  for (const s of samples) {
    const e = decimalEvidence(s);
    if (e === ",") comma++;
    else if (e === ".") dot++;
  }
  return comma > dot ? "," : dot > comma ? "." : undefined;
}

/** A value whose one separator is followed by three digits: "12,000" is twelve thousand in one file and twelve in another. */
const ONE_GROUP = /^[^\d]*[1-9]\d{0,2}([.,])(\d{3})(?!\d)[^\d.,]*$/;

export interface ColumnDecimal {
  readonly decimal: DecimalSeparator;
  /** Nothing in the file settles whether the separators set off thousands or decimals; they are read as thousands. */
  readonly doubt: boolean;
}

/**
 * How a column writes its numbers: its own evidence, else the table's (`fallback`). With neither, a column whose every
 * separator is followed by three digits could be read two ways. A comma is thousands, and said so when the values
 * read as naturally either way (a count, or all of them ending in ",000"). A dot is thousands in an amount or a count,
 * when all end in ".000", or beside whole numbers in the hundreds ("1.200" and "950"; not hours of "7.500" and "8"),
 * and always said so.
 */
export function columnDecimal(
  cells: readonly (string | number)[],
  o: { readonly fallback?: DecimalSeparator | undefined; readonly isCount?: boolean; readonly isMoney?: boolean } = {},
): ColumnDecimal {
  const texts = cells.filter((c): c is string => typeof c === "string");
  const known = decimalMajority(texts) ?? o.fallback;
  if (known) return { decimal: known, doubt: false };
  const isMarked = (c: string | number): c is string => typeof c === "string" && /\d[.,]\d/.test(c);
  const marked = cells.filter(isMarked);
  const groups = marked.map((t) => ONE_GROUP.exec(t));
  const plain = { decimal: ".", doubt: false } as const;
  if (!marked.length || groups.some((g) => !g)) return plain;
  const zeros = groups.every((g) => g?.[2] === "000");
  if (groups.every((g) => g?.[1] === ",")) {
    // Grouping leaves values under a thousand without a mark, so a column that has some is not in doubt.
    const all = marked.length === cells.length;
    return { decimal: ".", doubt: all && (o.isCount === true || (zeros && !marked.some((t) => detectCurrency(t)))) };
  }
  const others = cells.filter((c) => !isMarked(c));
  const plainValues = others.map((c) => (typeof c === "number" ? c : (parseNumber(c)?.value ?? Number.NaN)));
  const wholes = plainValues.every(Number.isInteger) && plainValues.some((v) => Math.abs(v) >= 100);
  return o.isCount || o.isMoney || zeros || wholes ? { decimal: ",", doubt: true } : plain;
}

export function parseNumber(raw: string, decimal: DecimalSeparator = "."): ParsedNumber | undefined {
  let s = raw.trim();
  if (!s) return undefined;
  const currency = detectCurrency(s);
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  const percent = /%\s*$/.test(s);
  s = s
    .replace(/%\s*$/, "")
    .replace(/US\$|\$|€|£|₽|руб\.?|сум|сўм|so['’‘`ʻ]?m\b|\b(USD|EUR|GBP|RUB|UZS|KZT|CNY|TRY)\b/gi, "")
    .replace(/[\s  ']/g, "");
  if (/^[-−–]/.test(s)) {
    negative = !negative;
    s = s.slice(1);
  }
  if (decimal === ",") s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  if (!/^\d+(\.\d+)?$/.test(s) && !/^\.\d+$/.test(s)) return undefined;
  const n = Number(s) * (negative ? -1 : 1);
  return { value: percent ? n / 100 : n, percent, ...(currency ? { currency } : {}) };
}
