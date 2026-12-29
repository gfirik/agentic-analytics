// How much of a workbook is read (security spec §5).
export const MAX_CELLS_PER_SHEET = 2_000_000;
/** All sheets together: a small file can hold hundreds of sparse sheets, each under the per-sheet limit. */
export const MAX_CELLS_PER_WORKBOOK = 4_000_000;
