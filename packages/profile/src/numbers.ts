// Locale-aware number parsing (ingestion spec §6): "1 234,56", "1,234.56", "1.234,56", "(12)", "12%",
// with currency symbols or codes. The decimal separator is decided per column, by majority evidence.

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

/** The column's decimal separator: majority of evidence, "." when there is none. */
export const detectDecimal = (samples: readonly string[]): DecimalSeparator => decimalMajority(samples) ?? ".";

/** A value whose one separator is followed by three digits: "12,000" is twelve thousand in one file and twelve in another. */
const ONE_GROUP = /^[^\d]*[1-9]\d{0,2}[.,](\d{3})(?!\d)[^\d.,]*$/;

/**
 * Whether a column with no evidence of its own reads two ways. Thousands grouping leaves values under a thousand
 * without a separator, so only a column where every value has one is in doubt: a count column, or any column whose
 * values all end in ",000" and name no currency.
 */
export function ambiguousThousands(samples: readonly string[], isCount: boolean): boolean {
  const groups = samples.map((s) => ONE_GROUP.exec(s)?.[1]);
  if (!samples.length || groups.some((g) => g === undefined)) return false;
  return isCount || (groups.every((g) => g === "000") && !samples.some((s) => detectCurrency(s)));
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
