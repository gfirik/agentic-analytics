// The draft report (report-schema v1): everything EXPLAIN and DECIDE produced, plus sources, metric definitions,
// assumptions, data quality, open questions and every fact referenced (with the facts those depend on). The
// draft is unverified (`verified: false` everywhere, zero verification counts); M9's verifier checks it and M10
// renders it. Text the engine writes here contains no numerals: they live in facts (report-schema §3).

import { nextFactNumber, persistFacts } from "@agentic-analytics/analysis";
import { describeMetric } from "@agentic-analytics/metrics";
import { type FileGroup, type ProfileSummary, periodOf } from "@agentic-analytics/profile";
import {
  type Assumption,
  type Claim,
  type Fact,
  FILE_NOT_READ_KINDS,
  type Finding,
  type MetricDef,
  type OpenQuestion,
  PARTIAL_PERIOD_NOTE,
  placeholders,
  type QualityIssue,
  REPORT_SCHEMA_ID,
  type Recommendation,
  type RecommendationsNote,
  type Report,
  type ReportMetric,
  type Source,
  whyNotAdded,
} from "@agentic-analytics/schema";
import { loadUnions, sql, type Workspace, withUnionsOf } from "@agentic-analytics/store";
import { caveatAssumptions } from "./caveats.ts";
import { label, q } from "./claims.ts";
import type { Downgraded, Dropped } from "./explain.ts";
import { fileIssueText } from "./file-issues.ts";
import { qualityCount } from "./quality.sql.ts";
import { sectionFactIds } from "./sections.ts";
import { businessModelAffects, roleAssumptions, type SemanticsInput, semanticsParts, visibleRoles } from "./semantics.ts";
import { noNumerals } from "./text-rules.ts";
import type { OpenQuestionDraft } from "./tools.ts";
import { withheld } from "./withhold.ts";

export interface DraftInput {
  readonly jobId: string;
  readonly generatedAt: string;
  readonly engine: Report["engine"];
  readonly period: Report["period"];
  readonly objective: Report["objective"];
  readonly defs: readonly MetricDef[];
  readonly headline: string;
  /** Set when the job read no numbers: `summary.no_numbers` carries the reason (report-schema §1). */
  readonly noNumbers?: NonNullable<Report["summary"]["no_numbers"]>;
  readonly findings: readonly Finding[];
  readonly recommendations: readonly Recommendation[];
  /** Why there are findings but no recommendations, when DECIDE knows (report-schema §1). */
  readonly recommendationsNote?: RecommendationsNote;
  /** Developer-facing open questions from the analysis (mapped to report wording here). */
  readonly analysisQuestions: readonly string[];
  readonly askedQuestions: readonly OpenQuestionDraft[];
  readonly quarantined: readonly string[];
  readonly dropped: readonly Dropped[];
  readonly downgraded: readonly Downgraded[];
  readonly facts: ReadonlyMap<string, Fact>;
  /** The claims code built for each finding (`codeClaimsOf`): the engine caveats are decided from these, never from model claims. */
  readonly codeClaims?: ReadonlyMap<string, readonly Claim[]>;
  /** An incomplete last month the analysis left out (it becomes an assumption). */
  readonly partialPeriod?: string;
  /** Files with sales that no metric reads. */
  readonly notCounted?: ProfileSummary["tables"];
  /** The measured file, when others with the same columns were not added to it (it becomes an assumption). */
  readonly measuredAlone?: string;
  /** Files read as one table, and files held back until a person answers (ingestion spec §7a). */
  readonly fileGroups?: readonly FileGroup[];
  /** Documents were given but the job ran without a model, so nobody read them (it becomes an assumption). */
  readonly documentsNotRead?: boolean;
  /** Roles, table kinds and the business model from PROFILE (M15; report-schema §5b). Absent: the report carries none. */
  readonly semantics?: SemanticsInput;
  readonly readAs?: ReadAs;
  /** The scorecard, concentration and "Analyses not run" sections the analysis built (M15; `reportSections`). */
  readonly sections?: Pick<Report, "scorecard" | "overview" | "concentration" | "analyses_not_run">;
}

type ReadAs = NonNullable<ProfileSummary["read_as"]>;

/** Names listed one by one, each with its spellings; the rest are said to be more. */
const MERGED_NAMES = 8;

/** What was done so that files that differ a little are read as one: each a sentence the owner can check. */
function readingNotes(groups: readonly FileGroup[], as: ReadAs | undefined): string[] {
  const out: string[] = [];
  for (const g of groups) {
    const name = (id: string) => {
      const f = g.files.find((x) => x.table_id === id);
      const alike = g.files.filter((x) => x.file === f?.file).length > 1;
      return `${q(withheld(f?.file ?? ""))}${alike && f?.sheet ? `, sheet ${q(withheld(f.sheet))}` : ""}`;
    };
    for (const r of g.repeated ?? []) {
      const [out_, kept] = [name(r.table_id), name(r.in)];
      const days = r.from === r.to ? `in ${r.from}` : `from ${r.from} to ${r.to}`;
      if (r.chosen)
        out.push(`${kept} and ${out_} tell different sales ${days}: ${kept} is used, as you chose, and those of ${out_} are left out.`);
      else if (g.files.find((f) => f.table_id === r.table_id)?.rows === 0)
        out.push(`Everything in ${out_} is in ${kept} too, so it was counted once.`);
      else out.push(`The sales ${days} are the same in ${kept} and in ${out_}, so they were counted once.`);
    }
  }
  for (const r of as?.renamed ?? [])
    out.push(
      `The column ${q(withheld(r.from))} in ${q(withheld(r.file))} was read as ${q(withheld(r.to))}, as the other files call it: it holds the same thing.`,
    );
  const merged = as?.merged ?? [];
  for (const m of merged.slice(0, MERGED_NAMES))
    out.push(`${m.spellings.map((s) => q(withheld(s))).join(", ")} were counted as one ${m.kind}, ${q(withheld(m.name))}.`);
  if (merged.length > MERGED_NAMES)
    out.push(
      "More names written in several ways, with other letter case, spaces, quotation marks or legal form, were counted as one each.",
    );
  return out;
}

const namesList = (names: readonly string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");

const fileList = (g: FileGroup) => {
  const files = [...new Set(g.files.map((f) => q(withheld(f.file))))];
  // The sheets of one workbook go by their own names.
  return files.length > 1 ? namesList(files) : `${namesList(g.files.map((f) => q(withheld(f.sheet ?? f.file))))} in ${files[0]}`;
};

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function reportSources(ws: Workspace): Promise<Source[]> {
  const rows = await ws.all<{
    id: string;
    kind: string;
    file: string | null;
    sha256: string | null;
    sheet: string | null;
    range_a1: string | null;
    page: number | null;
    section: string[] | null;
    char_start: number | null;
    char_end: number | null;
    text: string | null;
    meta: string | null;
  }>(sql`SELECT s.id, s.kind, f.name AS file, f.sha256, s.sheet, s.range_a1, s.page, s.section, s.char_start, s.char_end, s.text,
        s.meta::VARCHAR AS meta
      FROM sources s LEFT JOIN files f ON f.id = s.file_id ORDER BY s.id`);
  const out: Source[] = [];
  for (const r of rows) {
    if (r.kind === "web") {
      // External (security §4): the page as fetched, identified by its URL and the hash of the text we kept.
      const m = JSON.parse(r.meta ?? "{}") as { url?: string; title?: string; fetched_at?: string };
      out.push({
        id: r.id,
        file: m.url ?? "",
        sha256: await sha256(r.text ?? ""),
        kind: "web",
        external: true,
        locator: { url: m.url ?? "", title: m.title ?? "", fetched_at: m.fetched_at ?? "" },
      });
    } else if (r.kind === "table")
      out.push({
        id: r.id,
        file: r.file ?? "",
        sha256: r.sha256 ?? "",
        kind: "table",
        external: false,
        locator: { ...(r.sheet ? { sheet: r.sheet } : {}), range: r.range_a1 ?? "A1", table_id: r.id },
      });
    else
      out.push({
        id: r.id,
        file: r.file ?? "",
        sha256: r.sha256 ?? "",
        kind: r.kind === "email" ? "email" : "document",
        external: false,
        locator: {
          ...(r.page ? { page: r.page } : {}),
          ...(r.section?.length ? { section: r.section.join(" › ") } : {}),
          char_start: r.char_start ?? 0,
          char_end: r.char_end ?? 0,
        },
      });
  }
  return out;
}

/** Report wording for a quality issue: plain words by kind, the file in quotes (file names carry digits). */
const ISSUE_WORDING: Record<string, string> = {
  unit_error: "Some values look like they are in a different unit than the rest of the column",
  negative_quantity: "Some quantities are negative",
  rate_above_100: "Some rates are above one hundred percent",
  negative_amount:
    "Some sales amounts are negative, and no column says they are returns. They were taken off the total; check that they are not typing mistakes",
  zero_amount: "Some sales have a quantity but an amount of zero: goods given for nothing, or a price nobody filled in",
  non_monotone_cumulative:
    "A cumulative series falls from one period to the next within a year; this is likely a revision or a negative month, and the figures are used as given",
  future_date: "Some dates are after today's date",
  mixed_currency: "Amounts are in more than one currency",
  unparseable_value: "Some values could not be read as numbers or dates",
  date_format_ambiguity: "Some dates could be read as day-month or month-day",
  date_format_conflict: "Dates use conflicting formats",
  date_order: "Dates are out of order",
  entity_link: "The same customer or supplier may appear under different names",
  hidden_sheet: "A hidden sheet was found",
  missing_cached_value: "Some formula results were not saved in the file",
  needs_ocr: "A scanned document has no text layer",
  no_tables_found: "No tables were found in a file",
  total_mismatch:
    "The rows do not add up to the total written in the file, so a row may be missing, repeated or read wrongly; the figures here use the rows",
  ambiguous_number:
    "Some numbers use a mark that could separate thousands or decimals, and nothing in the file decides; they were read as thousands",
  column_left_out: "A column beside the month columns is not a month, so it was left out",
  repeated_period: "Two columns name the same month, so the months across the sheet were not read as a series",
  possible_subtotals: "Some rows equal the sum of the rows under them, so they may be subtotals counted twice",
  duplicate_file: "A file was uploaded twice",
  suspicious_instruction: "Text that looks like instructions to an AI was found; this source was quarantined",
  missing_id: "Some rows have no identifier, so they can't be linked to a customer, order or document",
  missing_value: "Some values are empty, so the totals of the periods they fall in leave them out",
  prefixed_id: "Some document numbers carry a letter prefix the others lack; these are often cancellations or credit notes",
};

/** A file whose table is too short to read says what is missing. */
const TOO_FEW_ROWS = "A file has too few rows to read as a table: it needs at least three data rows under its header";

/** Added to a future-date issue on the table's period column: those rows never reach a measured period. */
const LEFT_OUT = "; those rows were left out of the analysis";

/** Which currency is counted and which are left out, by code; a name the file made up is text from the file and is not repeated. */
function countedIn(issues: readonly { readonly counted: string | null; readonly left_out: string | null }[]): string {
  const isCode = (c: string) => /^[A-Z]{3}$/.test(c);
  const counted = [...new Set(issues.flatMap((x) => x.counted ?? []))];
  const [main] = counted;
  if (counted.length !== 1 || !main || !isCode(main)) return "";
  const left = [...new Set(issues.flatMap((x) => (x.left_out ? Object.keys(JSON.parse(x.left_out)) : [])))];
  return `. Only those in ${main} are counted; those in ${left.length && left.every(isCode) ? namesList(left.sort()) : "other currencies"} are left out, because nothing is converted`;
}

/** A grouped quality issue cites at most this many rows. */
const MAX_CITED_ROWS = 20;

async function qualityIssues(ws: Workspace, quarantined: readonly string[]): Promise<{ issues: QualityIssue[]; facts: Fact[] }> {
  const rows = await ws.all<{
    id: string;
    kind: string;
    severity: QualityIssue["severity"];
    file: string | null;
    source_id: string | null;
    rows: number[] | null;
    column_name: string | null;
    prefix: string | null;
    left_out: string | null;
    counted: string | null;
    cause: string | null;
    n: string | null;
    quantity: string | null;
  }>(
    sql`SELECT i.id, i.kind, i.severity, f.name AS file, i.source_id, i.rows, i.column_name, i.details->>'prefix' AS prefix, i.details->>'left_out' AS left_out, i.details->>'counted' AS counted, i.details->>'cause' AS cause,
               i.details->>'count' AS n, i.details->>'quantity' AS quantity
        FROM quality_issues i LEFT JOIN files f ON f.id = i.file_id ORDER BY TRY_CAST(substr(i.id, 2) AS INTEGER), i.id`,
  );
  // One report item per kind of issue in one column of one table: a real file can have thousands of negative
  // quantities, and a list of thousands of identical items hides every other issue. The item cites the first rows.
  // Files read as one table are one table here too: twelve monthly files say it once.
  const unionOf = new Map([...(await loadUnions(ws))].flatMap(([id, members]) => members.map((m) => [m, id] as const)));
  const groups = new Map<string, (typeof rows)[number][]>();
  for (const r of rows) {
    const union = r.column_name && unionOf.get(r.source_id ?? "");
    const key = JSON.stringify(union ? [r.kind, union, r.column_name] : [r.kind, r.file, r.source_id, r.column_name]);
    const group = groups.get(key);
    if (group) group.push(r);
    else groups.set(key, [r]);
  }
  // A return has its quantity and its amount below zero: the amount's note says it for both.
  const placeOf = (r: (typeof rows)[number]) => (r.rows ?? []).map((row) => `${r.source_id}/${row}`);
  for (const amounts of [...groups.values()].filter((g) => g[0]?.kind === "negative_amount"))
    for (const [key, quantities] of groups) {
      if (quantities[0]?.kind !== "negative_quantity") continue;
      const places = new Set(quantities.flatMap(placeOf));
      const all = amounts.reduce((a, r) => a + Number(r.n ?? 0), 0);
      if (places.size === all && amounts.flatMap(placeOf).every((p) => places.has(p))) groups.delete(key);
    }
  const rank = { high: 0, medium: 1, low: 2 } as const;
  // Grouped items are numbered Q1, Q2, … in order. Nothing in the report refers to a quality item by id (claims cite
  // facts, assumptions and questions cite findings), so the workspace ids (one per flagged row) need not survive.
  // A column-level item states how many rows it covers, as a fact computed by SQL (the verifier re-runs it), so the
  // report says "2,431 rows" without a numeral in its text and without citing every row.
  const issues: QualityIssue[] = [];
  const facts: Fact[] = [];
  let next = await nextFactNumber(ws);
  for (const [i, g] of [...groups.values()].entries()) {
    const r = g[0] as (typeof rows)[number];
    const fileText = FILE_NOT_READ_KINDS.has(r.kind) ? fileIssueText(r.kind, r.cause ?? undefined, r.file ?? "") : undefined;
    if (fileText) {
      issues.push({ id: `Q${i + 1}`, kind: r.kind, severity: r.severity, description: fileText, citations: [] });
      continue;
    }
    const leftOut =
      r.kind === "future_date" && g.some((x) => x.left_out === "true") ? LEFT_OUT : r.kind === "mixed_currency" ? countedIn(g) : "";
    const wording = r.kind === "no_tables_found" && r.cause === "too_few_rows" ? TOO_FEW_ROWS : ISSUE_WORDING[r.kind];
    const what = `${wording ?? `Data issue: ${r.kind.replace(/_/g, " ")}`}${leftOut}`;
    const where = [
      r.column_name ? `column ${q(r.column_name)}` : "",
      r.file ? `in ${q(r.file)}${new Set(g.map((x) => x.file)).size > 1 ? " and other files" : ""}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    const severity = g.map((x) => x.severity).sort((a, b) => rank[a] - rank[b])[0] ?? r.severity;
    const citations = [...new Set(g.flatMap((x) => x.source_id ?? []))].map((source_id) => {
      const cited = [...new Set(g.flatMap((x) => (x.source_id === source_id ? (x.rows ?? []) : [])))].sort((a, b) => a - b);
      return { source_id, ...(cited.length ? { rows: cited.slice(0, MAX_CITED_ROWS) } : {}) };
    });
    const prefixes = [...new Set(g.flatMap((x) => (x.prefix ? [x.prefix] : [])))];
    // Of files read as one table, the rows that were counted: a sale that two of them hold is one.
    const table = unionOf.get(r.source_id ?? "") ?? r.source_id;
    const count =
      table && r.column_name
        ? qualityCount(r.kind, table, r.column_name, { prefixes, ...(r.quantity ? { quantity: r.quantity } : {}) })
        : undefined;
    let howMany = "";
    if (count) {
      const value = Number((await ws.one<{ value: number }>(count))?.value ?? 0);
      const fact: Fact = {
        id: `N${next++}`,
        label: `rows with ${r.kind.replace(/_/g, " ")} in ${r.column_name}`,
        value,
        unit: "count",
        computation: { kind: "sql", sql: count.text, params: Object.fromEntries(count.params.map((p, j) => [`$${j + 1}`, p])) },
        citations,
        verified: false,
      };
      facts.push(fact);
      howMany = `{{${fact.id}}} rows`;
    }
    issues.push({
      id: `Q${i + 1}`,
      kind: r.kind,
      severity,
      description: `${what}${where || howMany ? ` (${[where, howMany].filter(Boolean).join("; ")})` : ""}.`,
      citations,
    });
  }
  await persistFacts(ws, facts);
  const files = new Map(
    (await ws.all<{ id: string; file: string }>(sql`SELECT s.id, f.name AS file FROM sources s JOIN files f ON f.id = s.file_id`)).map(
      (r) => [r.id, r.file],
    ),
  );
  for (const [i, src] of quarantined.entries())
    issues.push({
      id: `QX${i + 1}`,
      kind: "suspicious_instruction",
      severity: "medium",
      description: `${ISSUE_WORDING.suspicious_instruction} (${q(files.get(src) ?? src)}).`,
      citations: [{ source_id: src }],
    });
  return { issues, facts };
}

/**
 * Analysis open questions are developer strings, one per metric and test; the report asks for what the owner can give, once.
 * How small members were grouped is not theirs to answer.
 */
export function reportQuestion(s: string): Omit<OpenQuestion, "id"> | undefined {
  if (!/^(?:Year-over-year for|Trend test needs|Trend-break test needs|Anomaly test needs)/.test(s)) return undefined;
  return {
    question: "Can you add more than a year of history?",
    why_it_matters: "With the same months of last year, a usual seasonal swing can be told apart from a real change.",
    would_change: [],
  };
}

/** Every fact id a report part references, plus the inputs those facts were computed from. */
function closure(ids: Iterable<string>, facts: ReadonlyMap<string, Fact>): Fact[] {
  const seen = new Set<string>();
  const stack = [...ids];
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    const f = facts.get(id);
    if (!f) continue;
    seen.add(id);
    stack.push(...(f.computation.inputs ?? []));
  }
  return [...seen].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))).map((id) => facts.get(id) as Fact);
}

export async function buildDraft(ws: Workspace, input: DraftInput): Promise<Report> {
  const sqlOf = new Map((await ws.all<{ id: string; sql: string }>(sql`SELECT id, sql FROM metric_defs`)).map((r) => [r.id, r.sql]));
  const metrics: ReportMetric[] = input.defs.map((d) => ({
    ...d,
    plain: describeMetric(d, input.defs, input.period.grain),
    sql: sqlOf.get(d.id) ?? "",
  }));

  const usesMetric = (f: Finding, metric: string) => f.claims.some((c) => c.facts.some((id) => input.facts.get(id)?.metric_id === metric));
  const assumptions: Assumption[] = input.defs
    .filter((d) => d.status !== "confirmed")
    .map((d, i) => ({
      id: `A${i + 1}`,
      text: `The definition of ${label(d.label)} was drafted automatically and not confirmed by you.`,
      affects: input.findings.filter((f) => usesMetric(f, d.id)).map((f) => f.id),
    }));
  const everywhere = input.findings.map((f) => f.id);
  const assume = (text: string) => assumptions.push({ id: `A${assumptions.length + 1}`, text, affects: everywhere });
  // Report text carries no free numerals, so the month is not named here; report.period.to shows where it stops.
  if (input.partialPeriod) assume(PARTIAL_PERIOD_NOTE);
  if (input.measuredAlone)
    assume(
      `${q(withheld(input.measuredAlone))} was measured without the other tables that have the same columns: put them in one table to see them together.`,
    );
  for (const text of readingNotes(input.fileGroups ?? [], input.readAs)) assume(text);
  const left = (input.notCounted ?? []).map((t) => ({
    file: withheld(t.sheet && input.notCounted?.some((o) => o !== t && o.file === t.file) ? `${t.file}, ${t.sheet}` : t.file),
    first: periodOf(t.date_first ?? "", input.period.grain),
    last: periodOf(t.date_last ?? t.date_first ?? "", input.period.grain),
  }));
  if (left.length && !input.measuredAlone)
    assume(
      `${namesList(left.map((f) => q(f.file)))} ${left.length > 1 ? "were" : "was"} not counted in any figure here: the columns are not the same as in the files that were.`,
    );
  // A month whose sales stand in a file that was not counted is not a month without sales.
  const overview = input.sections?.overview;
  const gaps = overview?.gaps?.filter((p) => !left.some((f) => f.first <= p && p <= f.last));
  const { gaps: _all, ...rest } = overview ?? ({} as NonNullable<typeof overview>);
  const sections = {
    ...input.sections,
    ...(overview ? { overview: { ...rest, ...(gaps?.length ? { gaps } : {}), ...(left.length ? { not_counted: left } : {}) } } : {}),
  };
  const measured = new Set(input.defs.map((d) => d.table));
  const filtered = input.defs.find((d) => d.id === "revenue" && d.filters?.length);
  if (filtered) assume(`Rows marked as returned or cancelled are left out of ${filtered.label}.`);
  for (const g of input.fileGroups ?? [])
    if (g.decision === "added" && measured.has(g.table))
      assume(
        g.reasons?.length
          ? `${fileList(g)} were added together as one table, as you chose.`
          : `${fileList(g)} have the same columns${g.repeated?.length ? "" : " and cover different months"}, so they were added together as one table.`,
      );
  if (input.documentsNotRead) assume("Documents and emails were not read: that needs an AI model, and this report was made without one.");
  assumptions.push(...caveatAssumptions(input.findings, input.codeClaims ?? new Map(), input.facts, assumptions.length + 1));
  // One assumption per assumed role an analysis reads (semantics §5); confirmed roles need none.
  const unions = await loadUnions(ws);
  const quarantined = [...(await withUnionsOf(ws, input.quarantined))];
  const roleReads = input.semantics
    ? roleAssumptions(visibleRoles(input.semantics.roles, quarantined), input.defs, input.findings, usesMetric, assumptions.length + 1)
    : undefined;
  if (roleReads) assumptions.push(...roleReads.assumptions);
  const findings = input.findings.map((f) => ({
    ...f,
    assumptions: assumptions.filter((a) => a.affects.includes(f.id)).map((a) => a.id),
  }));

  const questions: OpenQuestion[] = [];
  const add = (oq: Omit<OpenQuestion, "id">) => {
    if (questions.some((x) => x.question === oq.question)) return;
    questions.push({ id: `Q${questions.length + 1}`, ...oq });
  };
  for (const g of input.fileGroups ?? [])
    if (g.decision === "asked")
      add({
        question: `Do ${fileList(g)} add up to a single table? They were not added, and nothing was measured from them: ${whyNotAdded(g.reasons ?? ["different_columns"])}.`,
        why_it_matters: "Measuring part of the data as if it were all of it, or adding files that overlap, gives a wrong total.",
        would_change: [],
      });
  for (const s of input.analysisQuestions) {
    const oq = reportQuestion(s);
    if (oq) add(oq);
  }
  for (const { finding, ...a } of input.askedQuestions)
    if (noNumerals(a.question) && noNumerals(a.why_it_matters))
      // The finding it was asked about, when that finding made it into the draft; otherwise the top one.
      add({ ...a, would_change: finding && findings.some((f) => f.id === finding) ? [finding] : findings.map((f) => f.id).slice(0, 1) });

  const bullets = findings.flatMap((f) => f.claims.slice(0, 1)).slice(0, 5);
  const referenced = [
    ...findings.flatMap((f) => [...f.claims.flatMap((c) => c.facts), ...(f.drivers ?? []).flatMap((d) => [d.fact, d.share_of_change])]),
    // What the finding's charts draw (report-schema §5c).
    ...findings.flatMap((f) => [...(f.series ?? []).map((p) => p.fact), ...(f.drivers_total ? [f.drivers_total] : [])]),
    ...input.recommendations.flatMap((r) => [
      ...r.rationale.flatMap((c) => c.facts),
      r.impact.low,
      r.impact.high,
      ...r.impact.inputs,
      r.check.threshold,
    ]),
  ];
  // Any placeholder in any text (the headline included) must resolve in the report: its fact goes in too.
  const texts = [
    input.headline,
    ...findings.flatMap((f) => [f.title, ...f.confidence_reasons]),
    ...input.recommendations.flatMap((r) => [r.action, r.risk, r.impact.horizon, ...(r.not_advised ? [r.not_advised] : [])]),
  ];
  const quality = await qualityIssues(ws, input.quarantined);
  const known = new Map([...input.facts, ...quality.facts.map((f) => [f.id, f] as const)]);
  const cited = closure(
    [
      ...referenced,
      ...sectionFactIds(input.sections ?? {}),
      ...[...texts, ...quality.issues.map((i) => i.description)].flatMap(placeholders),
    ],
    known,
  );
  // The business model is an assumption of its own, shown beside the others (semantics §4); its facts follow the quality facts.
  const semantics = input.semantics
    ? await semanticsParts(ws, input.semantics, `A${assumptions.length + 1}`, quarantined, roleReads?.byRole, unions)
    : undefined;
  // The business model's assumption affects the findings of the packs it puts first (semantics §4).
  const modelAffects = semantics ? businessModelAffects(semantics.business_model.model, findings, usesMetric, known) : [];
  if (semantics) assumptions.push({ ...semantics.assumption, affects: modelAffects });
  const withModel = semantics
    ? findings.map((f) => (modelAffects.includes(f.id) ? { ...f, assumptions: [...f.assumptions, semantics.assumption.id] } : f))
    : findings;
  const facts = semantics ? [...cited, ...semantics.facts] : cited;

  return {
    schema: REPORT_SCHEMA_ID,
    job_id: input.jobId,
    generated_at: input.generatedAt,
    engine: input.engine,
    period: input.period,
    objective: input.objective,
    sources: await reportSources(ws),
    metrics,
    assumptions,
    data_quality: quality.issues,
    summary: { headline: input.headline, bullets, ...(input.noNumbers ? { no_numbers: input.noNumbers } : {}) },
    findings: withModel,
    recommendations: [...input.recommendations],
    ...(input.recommendationsNote ? { recommendations_note: input.recommendationsNote } : {}),
    open_questions: questions,
    facts,
    ...(semantics ? { roles: semantics.roles, table_kinds: semantics.table_kinds, business_model: semantics.business_model } : {}),
    ...sections,
    verification: {
      numbers_checked: 0,
      numbers_mismatched: 0,
      rederived_metrics: 0,
      rederivation_mismatches: 0,
      definition_violations: 0,
      citations_checked: 0,
      citations_unsupported: 0,
      claims_dropped: unique(input.dropped),
      claims_downgraded: unique(input.downgraded),
    },
  };
}

/** The same claim can be judged in two findings (e.g. a metric and its component); list each verdict once. */
function unique<T>(list: readonly T[]): T[] {
  const seen = new Set<string>();
  return list.filter((x) => {
    const k = JSON.stringify(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
