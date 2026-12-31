// The confirm screen as plain text (semantics §5): the same lines for the CLI and for an MCP client. Roles come first,
// because a changed role changes which metrics code drafts; the metrics follow.
import { type CheckView, type ConfirmView, whyNotAdded } from "@agentic-analytics/schema";

const roleLine = (r: ConfirmView["roles"][number]): string =>
  `${r.table}.${r.label} → ${r.role} [${r.status}] (${r.evidence.length ? r.evidence.join("; ") : "no evidence"})`;

/** Lines for the roles, the table kinds and the business model. */
export function rolesScreenLines(v: ConfirmView): string[] {
  const out: string[] = ["Column roles (what each column means; they decide which analyses run):"];
  if (!v.roles.length) out.push("  (no column has a role)");
  for (const r of v.roles) out.push(`  ${roleLine(r)}`);
  if (v.columns_without_role.length) out.push(`  Without a role: ${v.columns_without_role.map((c) => `${c.table}.${c.label}`).join(", ")}`);
  out.push("", "Table kinds:");
  for (const k of v.table_kinds) out.push(`  ${k.table}: ${k.kind}${k.evidence.length ? ` (from ${k.evidence.join(", ")})` : ""}`);
  const b = v.business_model;
  out.push("", `Business model: ${b.model} [${b.status}]${b.signals.length ? ` (${b.signals.join("; ")})` : ""}`);
  return out;
}

/** The whole screen: roles, kinds and business model, then the drafted metrics in plain words. */
export function confirmScreenLines(v: ConfirmView): string[] {
  const left = v.check?.not_counted ?? [];
  return [
    ...rolesScreenLines(v),
    ...(left.length
      ? [
          "",
          "Not counted, because the columns are not the same:",
          ...left.map((f) => `  ${f.file}${f.sheet ? `, sheet ${f.sheet}` : ""}: ${f.rows} rows`),
        ]
      : []),
    ...(v.check?.other_currencies ?? []).map((o) => `Not counted: ${o.rows} rows in ${o.code}, ${o.total} in all; nothing is converted.`),
    "",
    "Metrics:",
    ...v.metrics.map((m) => `  - ${m.text}`),
  ];
}

/** The question about files that may not add up (ingestion spec §7a): why, then each file with its rows, dates and total. */
export function filesQuestionLines(check: CheckView): string[] {
  if (!check.may_not_add) return [];
  return [
    `These files have the same columns, but ${whyNotAdded(check.may_not_add)}:`,
    ...check.files.map((f) => {
      const parts = [
        `${f.rows} rows`,
        ...(f.first && f.last ? [`${f.first} to ${f.last}`] : []),
        ...(f.total === undefined ? [] : [`total ${f.total}`]),
      ];
      return `  ${f.file}${f.sheet ? `, sheet ${f.sheet}` : ""}: ${parts.join(", ")}`;
    }),
    ...(check.versions ?? []).flatMap((v) => [
      `Which is right for ${v.from} to ${v.to}?`,
      ...v.files.map((f) => `  ${f.table_id}: ${f.file}, ${f.rows} rows${f.total === undefined ? "" : `, total ${f.total}`}`),
    ]),
    ...(check.can_add
      ? []
      : ["They can't be added: a column has numbers in one and words or dates in another, or they are in different currencies."]),
  ];
}
