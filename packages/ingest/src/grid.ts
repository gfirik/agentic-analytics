// Spreadsheet → raw cell grids with SheetJS (spec §2). Formulas are never evaluated: the cached value is
// used, and a formula without one becomes an issue.
import * as XLSX from "xlsx";
import { addr } from "./a1.ts";
import { cleanText } from "./clean.ts";
import { IngestError } from "./errors.ts";
import { MAX_CELLS_PER_SHEET, MAX_CELLS_PER_WORKBOOK } from "./limits.ts";
import type { Grid } from "./regions.ts";
import type { Cell } from "./types.ts";

export interface SheetIssue {
  readonly kind: "missing_cached_value" | "too_many_cells" | "hidden_sheet";
  readonly sheet: string;
  readonly cell?: string;
  readonly message: string;
}

export function readWorkbookGrids(bytes: Uint8Array): { grids: Grid[]; issues: SheetIssue[] } {
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(bytes, {
      type: "array",
      cellFormula: true,
      cellNF: true,
      cellDates: false,
      // Row grouping (outline levels) is only read with the styles. The cost: formatted empty cells become objects too.
      cellStyles: true,
      dense: true,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/password|encrypt/i.test(message)) throw new IngestError("PASSWORD", "the workbook is password-protected", { cause: err });
    throw new IngestError("UNREADABLE", `the workbook could not be read: ${message}`, { cause: err });
  }
  const grids: Grid[] = [];
  const issues: SheetIssue[] = [];
  let budget = MAX_CELLS_PER_WORKBOOK;
  wb.SheetNames.forEach((sheetName, i) => {
    const ws = wb.Sheets[sheetName];
    const name = cleanText(sheetName);
    if (!ws?.["!ref"]) return;
    const hidden = (wb.Workbook?.Sheets?.[i]?.Hidden ?? 0) > 0;
    if (hidden) issues.push({ kind: "hidden_sheet", sheet: name, message: `sheet "${name}" is hidden; its tables are still read` });
    const range = XLSX.utils.decode_range(ws["!ref"]);
    const nRows = range.e.r - range.s.r + 1;
    const nCols = range.e.c - range.s.c + 1;
    if (nRows * nCols > MAX_CELLS_PER_SHEET) {
      issues.push({
        kind: "too_many_cells",
        sheet: name,
        message: `sheet "${name}" spans ${nRows * nCols} cells (limit ${MAX_CELLS_PER_SHEET}); skipped`,
      });
      return;
    }
    if (nRows * nCols > budget) {
      issues.push({
        kind: "too_many_cells",
        sheet: name,
        message: `sheet "${name}" does not fit the workbook limit of ${MAX_CELLS_PER_WORKBOOK} cells; skipped`,
      });
      return;
    }
    budget -= nRows * nCols;
    // Dense sheets hold rows of cells by position: far quicker to build and read than one object keyed by address.
    const data = ws["!data"] ?? [];
    const cells: (Cell | undefined)[][] = [];
    for (let r = range.s.r; r <= range.e.r; r++) {
      const row: (Cell | undefined)[] = [];
      for (let c = range.s.c; c <= range.e.c; c++) {
        const raw = data[r]?.[c] as XLSX.CellObject | undefined;
        const cell = raw ? toCell(raw) : undefined;
        if (raw?.f !== undefined && (raw.v === undefined || raw.v === null)) {
          issues.push({ kind: "missing_cached_value", sheet: name, cell: addr(r, c), message: `formula =${raw.f} has no cached value` });
        }
        row.push(cell);
      }
      cells.push(row);
    }
    const levels = new Map((ws["!rows"] ?? []).flatMap((x, r) => (x?.level ? [[r, x.level] as const] : [])));
    grids.push({
      sheet: name,
      hidden,
      r0: range.s.r,
      c0: range.s.c,
      cells,
      merges: ws["!merges"] ?? [],
      ...(levels.size ? { levels } : {}),
    });
  });
  return { grids, issues };
}

function toCell(raw: XLSX.CellObject): Cell | undefined {
  const extra = { ...(raw.f !== undefined ? { f: raw.f } : {}), ...(typeof raw.z === "string" && raw.z !== "General" ? { z: raw.z } : {}) };
  // A formula without a cached value has no trustworthy value: empty, plus a missing_cached_value issue.
  if (raw.f !== undefined && (raw.v === undefined || raw.v === null)) return { v: null, t: "z", ...extra };
  switch (raw.t) {
    case "n":
      if (typeof raw.v !== "number") return raw.f !== undefined ? { v: null, t: "z", ...extra } : undefined;
      {
        // A number too large to be a date stays a number, whatever its format says.
        const date = typeof raw.z === "string" && XLSX.SSF.is_date(raw.z) ? serialToIso(raw.v) : undefined;
        return date ? { v: date, t: "d", ...extra } : { v: raw.v, t: "n", ...extra };
      }
    case "s":
      return { v: cleanText(String(raw.v ?? "")), t: "s", ...extra };
    case "b":
      return { v: Boolean(raw.v), t: "b", ...extra };
    case "d":
      return { v: raw.v instanceof Date ? raw.v.toISOString().slice(0, 10) : String(raw.v), t: "d", ...extra };
    case "e":
      return { v: raw.w ?? "#ERROR", t: "e", ...extra };
    default:
      return raw.f !== undefined ? { v: null, t: "z", ...extra } : undefined;
  }
}

/** Excel serial date → ISO date (or date-time when the serial has a time part). */
export function serialToIso(serial: number): string | undefined {
  const d = XLSX.SSF.parse_date_code(serial);
  if (!d) return undefined;
  const date = `${String(d.y).padStart(4, "0")}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`;
  return d.H || d.M || d.S
    ? `${date}T${String(d.H).padStart(2, "0")}:${String(d.M).padStart(2, "0")}:${String(Math.floor(d.S)).padStart(2, "0")}`
    : date;
}
