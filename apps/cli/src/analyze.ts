// `aa analyze <paths…>` (interfaces §2): a full job through the job manager, as the API and MCP run it, with a live
// stage view and, without --yes, an interactive review of the drafted metrics. The report lands in
// `<out>/agentic-analytics/`.
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { filesQuestionLines, type JobManager, type JobOptions, ManagerError, rolesScreenLines } from "@agentic-analytics/core";
import type { InputFile } from "@agentic-analytics/ingest";
import { metricsYaml, parseMetricsYaml, type ReviewChoice, rolesYaml } from "@agentic-analytics/metrics";
import { reportSummaryText } from "@agentic-analytics/report";
import {
  type BusinessModelEntry,
  type ConfirmView,
  type MetricDef,
  type RoleEntry,
  type SameColumnsChoice,
  STAGE_NAMES,
  type VersionChoice,
  WHY_NOT_ADDED,
} from "@agentic-analytics/schema";
import { endingLines } from "./ending.ts";
import { ReviewEndedError, reviewEndedLines } from "./prompt.ts";
import { formatEvent, NO_NUMBERS_EXIT } from "./run.ts";

/** What the metric review asks a person (a terminal, or a script in tests). */
export interface ReviewPrompt {
  show(line: string): void;
  choose(question: string): Promise<ReviewChoice>;
  /** Returns the edited YAML of one metric (a `metrics:` file with that one entry, or the entry alone). */
  edit(yaml: string): Promise<string>;
  /** Whether files with the same columns are added together, or only one of them is measured. */
  files(): Promise<SameColumnsChoice>;
  /** Which of two files is right for the same days: its place in the list, or both when they are different sales. */
  version(files: readonly string[]): Promise<number | "both">;
}

export interface AnalyzeInput {
  readonly files: readonly InputFile[];
  readonly options: JobOptions;
  /** Folder the report is copied into (`<out>/agentic-analytics/`). */
  readonly out: string;
  readonly jobId?: string;
}

export interface AnalyzeDeps {
  readonly manager: JobManager;
  readonly print: (line: string) => void;
  /** Present unless --yes: the job pauses for review. */
  readonly review?: ReviewPrompt;
}

export interface ResumeDeps extends Omit<AnalyzeDeps, "review"> {
  readonly review: ReviewPrompt;
  /** Throws, with the fix, when no model would answer. */
  readonly preflight?: () => Promise<void>;
}

export interface AnalyzeResult {
  readonly code: number;
  readonly jobId: string;
  readonly reportPath?: string;
  readonly htmlPath?: string;
}

/** What the combined review sends back: roles first (they may re-draft the metrics), then the metrics. */
interface RolePass {
  readonly roles: RoleEntry[];
  readonly business_model: BusinessModelEntry;
  /** True when a role or the business model differs from what was shown. */
  readonly changed: boolean;
}

/** The text of a role edit: a bare role name, or `role: <name>`. */
const roleOf = (text: string): string =>
  text
    .trim()
    .replace(/^role\s*:\s*/i, "")
    .trim();

/**
 * The roles half of the screen (semantics §5): roles are accepted together or one by one, each edited (to any role of
 * the vocabulary) or dropped (`none`), then the business model. What is posted is confirmed; a role the person edits to the same value
 * is just accepted.
 */
async function reviewRoles(view: ConfirmView, review: ReviewPrompt): Promise<RolePass> {
  const roles: RoleEntry[] = [];
  let changed = false;
  // One question first, because a wide table has dozens of roles: accept them all, go through them one by one, or (drop)
  // leave them unconfirmed as assumptions.
  const group = view.roles.length
    ? await review.choose("Column roles: accept all, edit one by one, or drop (leave them unconfirmed, as assumptions)?")
    : "accept";
  if (group === "drop") view = { ...view, roles: [] };
  for (const r of view.roles) {
    const choice = group === "edit" ? await review.choose(`Role ${r.table}.${r.label}?`) : "accept";
    let role = r.role;
    if (choice === "drop") role = "none";
    if (choice === "edit") role = roleOf(await review.edit(`role: ${r.role}\n`)) || r.role;
    if (role !== r.role) changed = true;
    roles.push({ table: r.table, column: r.column, role });
  }
  const b = view.business_model;
  const choice = await review.choose(`Business model ${b.model}?`);
  let model = b.model;
  if (choice === "drop") model = "unknown";
  if (choice === "edit") model = roleOf((await review.edit(`model: ${b.model}\n`)).replace(/^model\s*:/i, "role:")) || b.model;
  if (model !== b.model) changed = true;
  return { roles, business_model: { model }, changed };
}

/** One pass over the drafted metrics: accept, edit or drop each; returns the YAML to confirm, roles included. */
async function reviewMetricsPass(yaml: string, review: ReviewPrompt, texts: readonly string[], pass: RolePass): Promise<string> {
  const file = parseMetricsYaml(yaml);
  const grain = file.grain;
  const kept: MetricDef[] = [];
  for (const [i, d] of file.metrics.entries()) {
    review.show("");
    review.show(texts[i] ?? d.id);
    const choice = await review.choose(`Metric ${d.id}?`);
    if (choice === "drop") continue;
    if (choice === "edit") {
      const edited = await review.edit(metricsYaml([d], { grain }));
      // A whole metrics file, or one entry typed on its own.
      const text = /^\s*metrics\s*:/m.test(edited) ? edited : `version: 1\ngrain: ${grain}\nmetrics:\n${edited.replace(/^/gm, "  ")}`;
      kept.push(...parseMetricsYaml(text).metrics);
      continue;
    }
    kept.push(d);
  }
  return metricsYaml(kept, { grain, roles: pass.roles, business_model: pass.business_model });
}

function copyReport(manager: JobManager, id: string, out: string): string {
  const dest = join(out, "agentic-analytics");
  mkdirSync(dest, { recursive: true });
  const jobDir = join(manager.root, id);
  copyFileSync(join(jobDir, "report.json"), join(dest, "report.json"));
  copyFileSync(join(jobDir, "report.html"), join(dest, "report.html"));
  return dest;
}

/**
 * Follows a started job to its end: the live stage view, the review when it waits for one, then the summary and the
 * report's copy in `<out>/agentic-analytics/`.
 */
async function follow(id: string, out: string, deps: AnalyzeDeps): Promise<AnalyzeResult> {
  const { manager, print } = deps;
  const unsubscribe = await manager.subscribe(id, (e) => {
    const line = formatEvent(e);
    if (line) print(line);
    if (e.type === "progress" && e.message) print(`  … ${e.message}`);
  });
  try {
    let status = await manager.wait(id);
    while (status.status === "awaiting_confirmation" && deps.review) {
      let view = await manager.metrics(id);
      print("");
      if (view.check?.may_not_add) {
        for (const l of filesQuestionLines(view.check)) print(l);
        let answer: SameColumnsChoice;
        const versions: VersionChoice[] = [];
        try {
          for (const v of view.check.versions ?? []) {
            const chosen = await deps.review.version(v.files.map((f) => f.file));
            const [a, b] = v.files.map((f) => f.table_id) as [string, string];
            versions.push({ files: [a, b], use: chosen === "both" ? [a, b] : [chosen === 0 ? a : b] });
          }
          answer = versions.length ? "add" : view.check.can_add ? await deps.review.files() : "separate";
        } catch (err) {
          if (!(err instanceof ReviewEndedError)) throw err;
          print("");
          for (const l of reviewEndedLines(
            "the job is waiting for your answer about its files",
            `Continue where you stopped: aa jobs resume ${id}`,
          ))
            print(l);
          return { code: 1, jobId: id };
        }
        // JSON is valid YAML, so the answer needs no writer here.
        await manager.confirm(id, JSON.stringify({ version: 1, same_columns: answer, ...(versions.length ? { versions } : {}) }));
        status = await manager.wait(id);
        continue;
      }
      print("Review the column roles and the drafted metric definitions. Every number in the report is computed from them.");
      print("");
      for (const l of rolesScreenLines(view)) print(l);
      let yaml: string;
      try {
        // Roles first: a changed role changes which metrics code drafts, so they are re-drafted before the metrics are shown.
        const pass = await reviewRoles(view, deps.review);
        if (pass.changed) {
          const revised = await manager.confirm(
            id,
            rolesYaml(pass.roles, { grain: parseMetricsYaml(view.yaml).grain, business_model: pass.business_model }),
          );
          if (revised.status !== "awaiting_confirmation") throw new Error("the job did not keep waiting after the role edits");
          view = await manager.metrics(id);
          print("");
          print("Metrics drafted again from your role changes:");
        }
        print("");
        print("Metrics:");
        yaml = await reviewMetricsPass(
          view.yaml,
          deps.review,
          view.metrics.map((x) => x.text),
          pass,
        );
      } catch (err) {
        // The input ended (piped answers ran out, or stdin is closed): stop instead of asking again forever.
        if (err instanceof ReviewEndedError) {
          print("");
          const next = `Continue where you stopped: aa jobs resume ${id}`;
          for (const l of reviewEndedLines("the job is waiting for its roles and metrics", next)) print(l);
          return { code: 1, jobId: id };
        }
        // A role the engine refuses (not in the vocabulary, no such column): say why and review again.
        if (err instanceof ManagerError && err.code !== "NOT_FOUND" && err.code !== "BUSY" && err.code !== "NOT_READY") {
          print(`Not accepted: ${err.message}`);
          print("Review again.");
          continue;
        }
        // A typo in an edit: say why and review again.
        print(`That edit did not parse: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
        continue;
      }
      try {
        await manager.confirm(id, yaml);
      } catch (err) {
        if (!(err instanceof ManagerError) || err.code === "NOT_FOUND" || err.code === "BUSY" || err.code === "NOT_READY") throw err;
        print(`Not accepted: ${err.message}`);
        print("Review again.");
        continue;
      }
      status = await manager.wait(id);
    }
    if (status.status !== "done") {
      print("");
      const at = status.error?.stage ?? status.stage;
      print(`The job stopped at ${at ? STAGE_NAMES[at] : "?"}: ${status.error?.code}: ${status.error?.message}`);
      print("Completed stages are saved; fix the cause, then continue with:");
      print(`  aa jobs resume ${id}`);
      return { code: 1, jobId: id };
    }
    const report = await manager.report(id);
    const dest = copyReport(manager, id, out);
    print("");
    for (const l of reportSummaryText(report).split("\n")) print(l);
    print("");
    for (const l of endingLines(report, id, !status.numbers_only)) print(l);
    print("");
    print(`report: ${join(dest, "report.json")}`);
    print(`html:   ${join(dest, "report.html")}`);
    // Exit 2: the job finished but read no numbers, so there is nothing to act on (interfaces §2).
    return {
      code: report.summary.no_numbers ? NO_NUMBERS_EXIT : 0,
      jobId: id,
      reportPath: join(dest, "report.json"),
      htmlPath: join(dest, "report.html"),
    };
  } finally {
    unsubscribe();
  }
}

export async function analyzeCommand(input: AnalyzeInput, deps: AnalyzeDeps): Promise<AnalyzeResult> {
  const s = await deps.manager.create(input.files, { ...input.options, autoConfirm: !deps.review }, input.jobId);
  deps.print(`job ${s.job_id}`);
  return follow(s.job_id, input.out, deps);
}

/** `aa jobs resume`: a stopped job runs on, one waiting for review is reviewed here, a finished one says so. */
export async function resumeCommand(id: string, out: string, deps: ResumeDeps): Promise<AnalyzeResult> {
  const { manager, print } = deps;
  const { status, numbers_only } = await manager.status(id);
  if (status === "done") {
    print(`job ${id} is already finished; its report: ${join(manager.root, id, "report.html")}`);
    if (!numbers_only) print(`Ask about it: aa ask ${id} "why did it change?"`);
    return { code: 0, jobId: id };
  }
  if (status === "awaiting_confirmation") {
    if (!numbers_only) await deps.preflight?.();
  } else await manager.resume(id);
  return follow(id, out, deps);
}
