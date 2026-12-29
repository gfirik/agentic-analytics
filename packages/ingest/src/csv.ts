// CSV/TSV → grid (RFC 4180 quoting). Plain decimal numbers become numbers; anything locale-formatted
// ("1 234,56", "(12)") stays text for M3 normalization (spec §6), so nothing is guessed here.
import type { Grid } from "./regions.ts";
import { delimiterOf } from "./sniff.ts";
import type { Cell } from "./types.ts";

export function parseDelimited(text: string, delimiter?: string): string[][] {
  const d = delimiter ?? delimiterOf(text) ?? ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === d) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function delimitedToGrid(text: string, delimiter?: string): Grid {
  const raw = parseDelimited(text, delimiter);
  // "1.234" is a decimal in one file and over a thousand in another. It is a number here when another value of the file
  // shows a decimal dot ("58.54") and none a decimal comma; else it stays as written, for its column to tell.
  const seen = (style: RegExp) => raw.some((r) => r.some((f) => style.test(f.trim())));
  const dots = seen(/^-?(?:\d+\.(?:\d|\d\d|\d{4,})|0\.\d+|\d{4,}\.\d+)$/) && !seen(/^-?[\d .]+,\d{1,2}$/);
  const cells = raw.map((r) => r.map((f) => toCell(f, dots)));
  return { hidden: false, r0: 0, c0: 0, cells, merges: [] };
}

function toCell(raw: string, dots: boolean): Cell | undefined {
  const s = raw.trim();
  if (s === "") return undefined;
  // Past fifteen digits a number loses digits (an account or card number), and "10.2026" is a month, not a decimal.
  if (!dots && /^-?[1-9]\d{0,2}\.\d{3}$/.test(s)) return { v: s, t: "s" };
  if (/^-?\d+(\.\d+)?$/.test(s) && !/^-?(0\d|\d{16})/.test(s) && !/^1[0-2]\.(19|20)\d\d$/.test(s)) return { v: Number(s), t: "n" };
  return { v: s, t: "s" };
}
