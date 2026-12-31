// The engine machine (DESIGN.md §6 "Engine machine"): the pipeline drawn as a factory line. This module is its data.
// The stations, their names and their order come from the same run as §1's pipeline stages
// (docs/assets/readme/pipeline.json, its event log's `stages`), grouped by one small mapping below.
// Nothing here computes or types a figure: every number shown is a stored value with its fact id, or a count the run
// recorded.
import type { PipelineData } from "../pipeline-scene.ts";
import type { PieceKind, SceneInput } from "./machine-scene.ts";
import type { StageFact, StageRow } from "./pipeline-stages.ts";

/** The Learn stage pages a station's sheet links to (apps/docs/src/content/docs/learn/stages/<slug>.mdx). */
export const LEARN_STAGES = [
  "analysis",
  "ingestion",
  "metric-layer",
  "models",
  "planner",
  "report",
  "retrieval",
  "security",
  "verifier",
  "web-lane",
] as const;
export type LearnStage = (typeof LEARN_STAGES)[number];

export type ModelRole = "planner" | "extractor" | "judge";

export type StationKey =
  | "doors"
  | "ingest"
  | "profile"
  | "metrics"
  | "analysis"
  | "index"
  | "web"
  | "explain"
  | "decide"
  | "verify"
  | "render";
export type SideKey = "vault" | "models";

/** The one mapping from the run's engine stages to the machine's stations (several stages can share one station). */
export const STATION_OF_STAGE: Readonly<Record<string, StationKey>> = {
  INGEST: "ingest",
  PROFILE: "profile",
  METRICS_DRAFT: "metrics",
  AWAIT_CONFIRM: "metrics",
  MEASURE: "analysis",
  DETECT: "analysis",
  DECOMPOSE: "analysis",
  INDEX_DOCS: "index",
  WEB_CONTEXT: "web",
  EXPLAIN: "explain",
  DECIDE: "decide",
  VERIFY: "verify",
  RENDER: "render",
};

interface Info {
  /** The engine's own name for the station. */
  readonly name: string;
  /** Its name in plain words. */
  readonly simple: string;
  /** What it does, in one plain sentence, then one more. */
  readonly plain: readonly [string, string];
  /** The model roles it calls; none means plain code. */
  readonly calls: readonly ModelRole[];
  /** Its Learn stage pages, the first one the main link. */
  readonly learn: readonly [LearnStage, ...LearnStage[]];
}

/** Each station's wording, drawing and Learn pages, in one place. Wording only: no figures. */
export const STATION_INFO: Readonly<Record<StationKey | SideKey, Info>> = {
  doors: {
    name: "Doors",
    simple: "Your files go in",
    plain: [
      "Where you hand over your files.",
      "The app's own page, a terminal command, an HTTP API, an MCP server for AI assistants and a Telegram bot: whichever you use, the same job starts.",
    ],
    calls: [],
    learn: ["ingestion"],
  },
  ingest: {
    name: "Ingest",
    simple: "Read the files",
    plain: [
      "Opens every file and finds the real tables in it.",
      "Titles, totals and several tables on one sheet are told apart; documents and emails are cut into sections. Every row remembers its file and row number.",
    ],
    calls: [],
    learn: ["ingestion"],
  },
  profile: {
    name: "Profile",
    simple: "Understand the columns",
    plain: [
      "Works out what each column means.",
      "Dates, money and its currency, customers; it flags problems such as duplicates or refunds, and screens cell text for instructions aimed at a model.",
    ],
    calls: [],
    learn: ["ingestion", "security"],
  },
  metrics: {
    name: "Metrics",
    simple: "Agree what to measure",
    plain: [
      "Decides what to measure, and lets you approve it.",
      "A model proposes each definition, or plain rules do when no model is connected; code checks every column it names and compiles it to SQL, and the app asks you when a file can be read more than one way.",
    ],
    calls: ["planner"],
    learn: ["metric-layer"],
  },
  analysis: {
    name: "Analysis",
    simple: "Calculate the numbers",
    plain: [
      "Every number is made here, by the database, not by a model.",
      "SQL computes each figure, tests a change against its own noise and splits it by who caused it. Each number is stored as a fact with an id, its query and the rows it read.",
    ],
    calls: [],
    learn: ["analysis"],
  },
  index: {
    name: "Index docs",
    simple: "Make documents searchable",
    plain: [
      "Makes your documents and emails searchable.",
      "Passages keep their exact source text, page and position. Text addressed to a model is screened and locked away first.",
    ],
    calls: [],
    learn: ["retrieval", "security"],
  },
  web: {
    name: "Web lane",
    simple: "Look things up online",
    plain: [
      "Optional: outside context, such as an industry benchmark.",
      "Before any search leaves your computer, customer names and amounts are removed from it; fetched pages are read only by the quarantined extractor.",
    ],
    calls: [],
    learn: ["web-lane", "security"],
  },
  explain: {
    name: "Explain",
    simple: "Find out why",
    plain: [
      "A model looks for why things changed.",
      "It sees the list of facts with their ids, never the raw data, and works through a few fixed tools. It writes {{N…}} placeholders, never a number.",
    ],
    calls: ["planner", "extractor"],
    learn: ["planner", "security"],
  },
  decide: {
    name: "Decide",
    simple: "Suggest what to do",
    plain: [
      "A model suggests what to do next.",
      "What each action could be worth is a range computed by code, with the metric and the date that will show whether it worked.",
    ],
    calls: ["planner"],
    learn: ["planner"],
  },
  verify: {
    name: "Verify",
    simple: "Check everything",
    plain: [
      "Nothing reaches you until it passes.",
      "Its checks recompute every number from its SQL, find every quote in its file and drop or reword any claim they can't prove. A small judge model only confirms that a quote supports its claim.",
    ],
    calls: ["judge"],
    learn: ["verifier"],
  },
  render: {
    name: "Render",
    simple: "Write the report",
    plain: [
      "Builds the final report.",
      "Each placeholder is filled with its checked fact; in the report, any number opens how it was computed.",
    ],
    calls: [],
    learn: ["report"],
  },
  vault: {
    name: "Workspace · job.duckdb",
    simple: "The job's database file",
    plain: [
      "One DuckDB file per job, where every station saves its work.",
      "Tables, facts, document passages, claims and checks live in it, and each stage is checkpointed there, so a job that stops resumes where it was.",
    ],
    calls: [],
    learn: ["report"],
  },
  models: {
    name: "Model room · planner · extractor · judge",
    simple: "The AI models",
    plain: [
      "Where the models work, each with one narrow job, behind glass.",
      "The planner drafts definitions, causes and actions; the extractor alone reads untrusted text; the judge checks quotes. They run on free endpoints or your own machine.",
    ],
    calls: [],
    learn: ["models", "security"],
  },
};

export interface Station {
  readonly key: StationKey | SideKey;
  /** "00"… for the stations on the line; empty for the vault and the model room. */
  readonly n: string;
  /** The engine stages behind it, in the order the run's event log reported them. */
  readonly stages: readonly string[];
  readonly info: Info;
  /** What it did in the recorded run: counts the run recorded, or facts with their ids. */
  readonly run: readonly StageRow[];
}

const fact = (f: { id: string; text: string }): StageFact => ({ id: f.id, text: f.text });

/** What each station did in the recorded run (only the run's own data, picked, never computed). */
function runRows(key: StationKey | SideKey, run: PipelineData): StageRow[] {
  const c = run.change;
  const d = run.driver;
  const v = run.verification;
  switch (key) {
    case "doors":
      return [
        { label: "Input folder", value: run.run.example },
        { label: "Files handed over", value: String(run.files.length) },
      ];
    case "ingest":
      return [
        { label: "Files read", value: String(run.files.length) },
        { label: "Tables found", value: String(run.profile.tables) },
        { label: "Document sections", value: String(run.profile.sections) },
      ];
    case "profile":
      return [{ label: "Data-quality issues", value: String(run.profile.issues) }];
    case "metrics":
      return [
        { label: run.metric.id, value: `${run.metric.formula}, per ${run.metric.grain}` },
        { label: "Status", value: run.metric.status },
      ];
    case "analysis":
      return [
        { label: `${c.metric}, ${c.fromPeriod}`, facts: [fact(c.from)] },
        { label: `${c.metric}, ${c.period}`, facts: [fact(c.to)] },
        { label: "Change", facts: [fact(c.delta), fact(c.pct)] },
        { label: `By ${d.dimension}: ${d.member}`, facts: [fact(d.delta), fact(d.share)] },
      ];
    case "index":
      return [
        { label: "Sections indexed", value: String(run.profile.sections) },
        ...run.docs.map((doc) => ({ label: doc.source_id, value: doc.file })),
      ];
    case "web":
      return run.web
        ? [
            { label: run.web.source_id, value: new URL(run.web.url).host },
            { label: "Gap to the benchmark", facts: [fact(run.web.gap)] },
            { label: "Source", value: run.run.web },
          ]
        : [{ label: "In this run", value: "off" }];
    case "explain": {
      const cause = run.docs.find((doc) => doc.grade === "document_supported") ?? run.docs[0];
      return cause
        ? [
            { label: "Cause found in", value: `${cause.source_id} · ${cause.file}` },
            { label: "Graded", value: (cause.grade ?? "ungraded").replace(/_/g, " ") },
          ]
        : [];
    }
    case "decide":
      return [
        { label: "Top action", value: run.action.text },
        { label: `Impact, ${run.action.horizon}`, facts: [fact(run.action.low), fact(run.action.high)] },
        { label: "Checked later by", value: run.action.check },
      ];
    case "verify":
      return [
        { label: "Numbers recomputed", value: `${v.numbers_checked} · ${v.numbers_mismatched} mismatched` },
        { label: "Citations checked", value: String(v.citations_checked) },
        { label: "Claims dropped · reworded", value: `${v.claims_dropped} · ${v.claims_downgraded}` },
      ];
    case "render":
      return [{ label: "Headline", value: run.headline }];
    case "vault":
      return [{ label: "Events recorded", value: String(run.run.events) }];
    case "models":
      return [{ label: "In this run", value: run.run.model }];
  }
}

/**
 * The stations on the line, in the order the run's event log reported their stages: the doors first (where a job
 * starts, before any stage), then one station per group of stages.
 */
export function machineStations(run: PipelineData): Station[] {
  const groups: { key: StationKey; stages: string[] }[] = [];
  for (const stage of run.stages) {
    const key = STATION_OF_STAGE[stage];
    if (!key) continue;
    const g = groups.find((x) => x.key === key);
    if (g) g.stages.push(stage);
    else groups.push({ key, stages: [stage] });
  }
  const line = [{ key: "doors" as StationKey, stages: [] as string[] }, ...groups];
  return line.map((g, i) => ({
    key: g.key,
    n: String(i).padStart(2, "0"),
    stages: g.stages,
    info: STATION_INFO[g.key],
    run: runRows(g.key, run),
  }));
}

/** The two pieces beside the line: the job's database file in front, the model room behind. */
export function sidePieces(run: PipelineData): Station[] {
  return (["vault", "models"] as const).map((key) => ({ key, n: "", stages: [], info: STATION_INFO[key], run: runRows(key, run) }));
}

/**
 * One stop of the scroll tour: one piece of the drawing (machine-scene.ts), named and explained the way a shop owner
 * would say it. Wording only: no figures.
 */
export interface TourStop {
  /** The piece's id: the key of its first station. */
  readonly key: StationKey;
  readonly kind: PieceKind;
  /** The label on the drawing: two or three words. */
  readonly short: string;
  readonly title: string;
  readonly text: string;
  /** The Learn page that explains it. */
  readonly learn: LearnStage;
  /** The engine's stations this piece stands for (the list below the drawing tells each one). */
  readonly members: readonly (StationKey | SideKey)[];
}

const TOUR: readonly TourStop[] = [
  {
    key: "doors",
    kind: "files",
    short: "Your sales files",
    title: "Your sales files go in",
    text: "Excel or CSV, one file or a whole folder, just as your shop or accounting program saved them.",
    learn: "ingestion",
    members: ["doors"],
  },
  {
    key: "ingest",
    kind: "read",
    short: "Read",
    title: "It finds the dates, money, customers and products",
    text: "If a file can be read in more than one way, it asks you a short question first.",
    learn: "ingestion",
    members: ["ingest", "profile"],
  },
  {
    key: "analysis",
    kind: "count",
    short: "Work out",
    title: "It works out what changed",
    text: "Sales month by month, then by customer and by product. Every number comes from your files, never from an AI.",
    learn: "analysis",
    members: ["metrics", "analysis", "vault"],
  },
  {
    key: "explain",
    kind: "reasons",
    short: "Reasons, optional",
    title: "It can also look for reasons",
    text: "Connect an AI model and it reads your letters and papers for the reason, and suggests what to do. Without one, the line runs straight past this booth.",
    learn: "planner",
    members: ["index", "web", "explain", "decide", "models"],
  },
  {
    key: "verify",
    kind: "check",
    short: "Check",
    title: "Every number is worked out twice",
    text: "Each light is one check. A dark one caught something that did not hold up, so it was left out, and your report says so.",
    learn: "verifier",
    members: ["verify"],
  },
  {
    key: "render",
    kind: "report",
    short: "Your report",
    title: "Your report comes out",
    text: "It shows what fell, by how much, and who stopped buying. Press any number to see where it came from.",
    learn: "report",
    members: ["render"],
  },
];

/** The tour's stops after the home view, each keeping only the stations this run has. */
export function tourStops(stations: readonly Station[]): TourStop[] {
  const present = new Set<string>([...stations.map((s) => s.key), "vault", "models"]);
  return TOUR.map((t) => ({ ...t, members: t.members.filter((k) => present.has(k)) })).filter((t) => t.members.length > 0);
}

/** A stored figure of the run (report.json `facts`). */
export interface RunFact {
  readonly id: string;
  readonly label: string;
  readonly value: number;
}

/**
 * What the report at the end of the line shows, from the run's own facts: sales for each month up to the month that
 * changed, and customers before and after it. The one who stopped buying comes last; the largest others come first.
 */
export function reportPicture(run: PipelineData, facts: readonly RunFact[]) {
  const { period, fromPeriod } = run.change;
  const metric = run.metric.id;
  const month = new RegExp(`^${metric}_(\\d{4}-\\d{2})$`);
  const months = facts
    .flatMap((f) => {
      const at = month.exec(f.label)?.[1];
      return at && at <= period ? [{ at, id: f.id, value: f.value }] : [];
    })
    .sort((a, b) => a.at.localeCompare(b.at));
  const customer = new RegExp(`^${metric}\\[customer=(.+)\\]_(\\d{4}-\\d{2})$`);
  const by = new Map<string, { name: string; before?: number; after?: number }>();
  for (const f of facts) {
    const m = customer.exec(f.label);
    if (!m?.[1] || (m[2] !== period && m[2] !== fromPeriod)) continue;
    const c = by.get(m[1]) ?? { name: m[1] };
    c[m[2] === period ? "after" : "before"] = f.value;
    by.set(m[1], c);
  }
  const both = [...by.values()].flatMap((c) =>
    c.before !== undefined && c.after !== undefined && c.before > 0 ? [{ name: c.name, before: c.before, after: c.after }] : [],
  );
  const stopped = both.filter((c) => c.after === 0).sort((a, b) => b.before - a.before)[0];
  const others = both
    .filter((c) => c.after > 0)
    .sort((a, b) => b.before - a.before)
    .slice(0, 2);
  return { months, customers: stopped ? [...others, stopped] : others, stopped };
}

/** What the 3D scene draws (machine-scene.ts SceneInput): the tour's pieces, the verifier's checks with what each failed, and the report's own figures. */
export function sceneInput(run: PipelineData, facts: readonly RunFact[]): SceneInput {
  const report = reportPicture(run, facts);
  return {
    pieces: tourStops(machineStations(run)).map((t) => ({ key: t.key, kind: t.kind })),
    checks: run.checks.map((c) => ({ check: c.check, failed: c.failed })),
    report: { months: report.months.map((m) => m.value), customers: report.customers.map(({ before, after }) => ({ before, after })) },
  };
}

/**
 * The still frames' sizes in pixels (scripts/site-assets.ts renders them; the page gives the same width and height): the
 * live section's home view in the stage beside its card (desktop) and on a phone's view, and one picture per tour stop.
 */
export const STILLS = { wide: [1600, 1160], tall: [720, 840], stop: [800, 600] } as const satisfies Record<
  string,
  readonly [number, number]
>;

/** The Learn page of a stage, under the site's base. */
export const learnPath = (slug: LearnStage) => `learn/stages/${slug}/`;
