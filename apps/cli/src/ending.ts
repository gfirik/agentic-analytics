// How a run ends on the terminal: what was shown of what was found, what was checked, and the next commands to type.
import type { Report } from "@agentic-analytics/schema";

/** `shown`: how many findings the summary above lists. */
export function shownLines(report: Report, shown: number): string[] {
  const found = report.findings.length;
  const { numbers_checked, numbers_mismatched, claims_dropped } = report.verification;
  const lines = [
    `${Math.min(shown, found)} of ${found} finding(s) shown; ${numbers_checked} number(s) checked against the data, ${numbers_mismatched} did not match.`,
  ];
  if (claims_dropped.length) lines.push(`${claims_dropped.length} statement(s) failed the checks and were left out.`);
  return lines;
}

/** The ending of `aa analyze` and `aa jobs resume`; 3 findings is what the summary lists. `canAsk`: false for a numbers-only job. */
export function endingLines(report: Report, jobId: string, canAsk = true): string[] {
  // A number the first finding quotes, so `explain` has something real to show.
  const fact = report.findings.flatMap((f) => f.claims.flatMap((c) => c.facts))[0] ?? report.facts[0]?.id;
  return [
    ...shownLines(report, 3),
    `job ${jobId}`,
    ...(report.summary.no_numbers === "files_not_added"
      ? [
          "Answer the question by running it again with:",
          "  --same-columns add        they are parts of a single table: add them up",
          "  --same-columns separate   they are not: measure the largest, and say so",
        ]
      : []),
    ...(canAsk ? [`Ask about it:       aa ask ${jobId} "why did it change?"`] : []),
    ...(fact ? [`Check any number:   aa explain ${jobId} ${fact}`] : []),
  ];
}
