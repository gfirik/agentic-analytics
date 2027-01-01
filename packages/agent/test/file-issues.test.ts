// Report wording for files that were not read: each names the file and the fix, with no free numeral.
import { FILE_NOT_READ_KINDS, findFreeNumerals } from "@agentic-analytics/schema";
import { describe, expect, it } from "vitest";
import { fileIssueText } from "../src/file-issues.ts";

describe("file rejection wording", () => {
  it("a gzip file: says gzip, names the file, tells the owner to unzip it", () => {
    const t = fileIssueText("archive_rejected", "gzip", "reviews.csv.gz");
    expect(t).toContain("“reviews.csv.gz”");
    expect(t).toContain("gzip-compressed");
    expect(t).toContain("gunzip");
  });

  it("says what an empty file, a picture and a false workbook are, in an owner's words", () => {
    expect(fileIssueText("unsupported_type", "empty", "a.xlsx")).toMatch(/^“a.xlsx” is empty/);
    expect(fileIssueText("unsupported_type", "picture", "a.png")).toMatch(/is a picture\. Add the table itself/);
    expect(fileIssueText("unreadable_file", "not_a_workbook", "a.xlsx")).toMatch(/named like an Excel file but is not one/);
  });

  it("a file with NUL bytes: names the cause and says what to save it as", () => {
    const t = fileIssueText("unsupported_type", "nul_bytes", "form10k_2023.txt");
    expect(t).toContain("“form10k_2023.txt”");
    expect(t).toMatch(/NUL bytes/);
    expect(t).toContain("Save it as Excel or CSV");
  });

  it("a too-large file: names the file, which limit, and the ways to shrink it", () => {
    const perFile = fileIssueText("too_large", "file_limit", "reviews.csv");
    const perJob = fileIssueText("too_large", "job_limit", "reviews.csv");
    for (const t of [perFile, perJob]) {
      expect(t).toContain("“reviews.csv”");
      expect(t).toContain("Drop the columns");
      expect(t).toContain("filter to the period");
      expect(t).toContain("split the file");
    }
    expect(perFile).toContain("per-file");
    expect(perJob).toContain("per-job");
  });

  it("a file over the job's file count says to run it in a separate job", () => {
    expect(fileIssueText("too_many_files", undefined, "x.csv")).toContain("separate job");
  });

  it("a file name that looks like a fact placeholder is not one once quoted", () => {
    expect(fileIssueText("unreadable_file", undefined, "{{N9}}.csv")).not.toMatch(/\{\{N\d+\}\}/);
  });

  it("every rejection kind has plain wording without a generated fallback or a free numeral", () => {
    for (const kind of FILE_NOT_READ_KINDS)
      for (const cause of [undefined, "gzip", "zip", "nul_bytes", "not_utf8", "file_limit", "job_limit", "unpacked_limit"]) {
        const t = fileIssueText(kind, cause, "a1.csv");
        expect(t, `${kind}/${cause}`).toBeTruthy();
        expect(t).not.toMatch(/Data issue/);
        expect(findFreeNumerals(t ?? "")).toEqual([]);
      }
  });
});
