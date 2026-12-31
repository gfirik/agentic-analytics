// How a report and its files are called on the page.

/** What a downloaded report is called: its own title, "What changed in your business · Jan–Dec 2026". */
export const reportName = (html: string): string =>
  (/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? "Sales report")
    .replaceAll("&amp;", "&")
    .replace(/ · /g, ", ")
    .replace(/[\\/:*?"<>|&]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The files of a report as one short name: "sales-2026-01.xlsx and 11 more files". */
export const filesName = (files: readonly string[]) =>
  files.length > 2 ? `${files[0]} and ${files.length - 1} more files` : files.join(", ");
