// File-type detection from magic bytes; the extension is only a hint (ingestion spec §1).
import type { FileKind, RejectCause } from "./types.ts";
import { readZipEntries } from "./zip.ts";

export type Sniffed =
  | { readonly kind: FileKind; readonly mime: string }
  | { readonly kind: "archive" | "unknown"; readonly mime: string; readonly reason: string; readonly cause: RejectCause };

const MIME: Record<FileKind, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  eml: "message/rfc822",
  txt: "text/plain",
  md: "text/markdown",
};

const startsWith = (b: Uint8Array, sig: readonly number[], at = 0) => sig.every((x, i) => b[at + i] === x);
const ext = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";

/** PNG, JPEG and GIF: an owner may photograph a table and add the photo. */
const PICTURES = [
  [0x89, 0x50, 0x4e, 0x47],
  [0xff, 0xd8, 0xff],
  [0x47, 0x49, 0x46, 0x38],
];
const PICTURE_EXT = /\.(png|jpe?g|gif|webp|heic|bmp|tiff?)$/i;

export function sniff(bytes: Uint8Array, name: string): Sniffed {
  const e = ext(name);
  const known = (kind: FileKind): Sniffed => ({ kind, mime: MIME[kind] });

  if (!bytes.length) return { kind: "unknown", mime: "application/x-empty", reason: "the file is empty", cause: "empty" };
  if (PICTURES.some((sig) => startsWith(bytes, sig)) || PICTURE_EXT.test(name))
    return { kind: "unknown", mime: "image/*", reason: "a picture; tables are read from spreadsheets", cause: "picture" };
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) return known("pdf"); // %PDF
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06])) {
    const entries = readZipEntries(bytes);
    const names = entries?.map((x) => x.name) ?? [];
    if (names.some((n) => n.startsWith("xl/"))) return known("xlsx");
    if (names.some((n) => n.startsWith("word/"))) return known("docx");
    if (!entries && (e === "xlsx" || e === "xlsm" || e === "docx"))
      return {
        kind: "unknown",
        mime: "application/zip",
        reason: "damaged Office file (ZIP directory unreadable)",
        cause: "damaged_office",
      };
    return {
      kind: "archive",
      mime: "application/zip",
      reason: "ZIP archives are not supported in v0.1; upload the files inside it",
      cause: "zip",
    };
  }
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    // OLE2 container: legacy .xls (SheetJS reads it). Legacy .doc is not supported.
    return e === "doc"
      ? { kind: "unknown", mime: "application/msword", reason: "legacy .doc is not supported; save as .docx", cause: "legacy_doc" }
      : known("xls");
  }
  if (startsWith(bytes, [0x1f, 0x8b]))
    return { kind: "archive", mime: "application/gzip", reason: "gzip archives are not supported in v0.1", cause: "gzip" };
  if (startsWith(bytes, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))
    return { kind: "archive", mime: "application/x-7z-compressed", reason: "7z archives are not supported in v0.1", cause: "seven_zip" };
  if (startsWith(bytes, [0x52, 0x61, 0x72, 0x21]))
    return { kind: "archive", mime: "application/vnd.rar", reason: "RAR archives are not supported in v0.1", cause: "rar" };

  const head = bytes.subarray(0, 64 * 1024);
  const text = decodeText(head);
  if (text === undefined) {
    // NUL bytes are what UTF-16 text and real binaries both have; otherwise the bytes are not valid UTF-8.
    const nul = head.includes(0);
    return {
      kind: "unknown",
      mime: "application/octet-stream",
      reason: nul ? "contains NUL bytes (binary, or text saved as UTF-16)" : "not valid UTF-8 text",
      cause: nul ? "nul_bytes" : "not_utf8",
    };
  }
  if (looksLikeEmail(text)) return known("eml");
  if (e === "md" || e === "markdown") return known("md");
  if (e === "txt") return known("txt");
  if (e === "tsv") return known("tsv");
  if (e === "csv") return known("csv");
  const d = delimiterOf(text);
  if (d === "\t") return known("tsv");
  if (d) return known("csv");
  // Named as a workbook, but neither one nor a table as text: said so, rather than read as a letter.
  if (/^xls[xm]?$/.test(e))
    return { kind: "unknown", mime: "text/plain", reason: "damaged: named as a workbook but not one", cause: "not_a_workbook" };
  return known("txt");
}

/**
 * The text of a file: UTF-16 with a byte order mark, UTF-8, or Windows-1251 whose high bytes read as Cyrillic words.
 * Undefined for binary content and other encodings.
 */
export function decodeText(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Allow a truncated multi-byte sequence at the cut-off point.
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, Math.max(0, bytes.length - 3)));
    } catch {
      return decodeCyrillic(bytes);
    }
  }
}

/**
 * Windows-1251, only when it can't be something else: the words with non-ASCII letters are wholly Cyrillic (Western
 * European accents land inside Latin words) and use the common Russian letters as often as real text does (Greek and
 * other single-byte alphabets don't).
 */
function decodeCyrillic(bytes: Uint8Array): string | undefined {
  const text = new TextDecoder("windows-1251").decode(bytes);
  const accented = (text.match(/\p{L}+/gu) ?? []).filter((w) => /\P{ASCII}/u.test(w));
  const cyrillic = accented.filter((w) => /^\p{Script=Cyrillic}+$/u.test(w));
  const letters = cyrillic.join("");
  const common = letters.match(/[оеаинтсрвл]/giu)?.length ?? 0;
  const words = cyrillic.filter((w) => w.length >= 3).length;
  return words >= 2 && cyrillic.length >= 0.9 * accented.length && common >= 0.45 * letters.length ? text : undefined;
}

function looksLikeEmail(text: string): boolean {
  const head = text.split(/\r?\n\r?\n/, 1)[0] ?? "";
  const headers = head.split(/\r?\n/).filter((l) => /^(From|To|Subject|Date|Received|Message-ID|MIME-Version|Return-Path):/i.test(l));
  return headers.length >= 3;
}

/** Title lines that may stand above a table's header. */
const MAX_TITLE_LINES = 5;

/**
 * The delimiter of a delimited text table: the same count ≥ 1 on the first non-empty lines. Up to a few title lines
 * with fewer of them may stand above.
 */
export function delimiterOf(text: string): "," | ";" | "\t" | "|" | undefined {
  const lines = text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(0, 10 + MAX_TITLE_LINES);
  if (lines.length < 2) return undefined;
  let best: { d: "," | ";" | "\t" | "|"; n: number } | undefined;
  for (const d of ["\t", ";", ",", "|"] as const) {
    const counts = lines.map((l) => countOutsideQuotes(l, d));
    for (let skip = 0; skip <= MAX_TITLE_LINES; skip++) {
      const table = counts.slice(skip, skip + 10);
      const n = table[0] ?? 0;
      // Below a title, three agreeing lines: two are too easily two sentences.
      if (n < 1 || table.length < (skip ? 3 : 2) || !table.every((c) => c === n) || !counts.slice(0, skip).every((c) => c < n)) continue;
      if (!best || n > best.n) best = { d, n };
      break;
    }
  }
  return best?.d;
}

function countOutsideQuotes(line: string, d: string): number {
  let n = 0;
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === d && !quoted) n++;
  }
  return n;
}
