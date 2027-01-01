# Spec: report schema `agentic-analytics.report/v1`

The report is the product's contract. It is defined in Zod in `packages/schema/src/report.ts`. JSON Schema is generated into `packages/schema/json/report.schema.json` (committed, guarded by the drift check) and published with every release. Field names are stable within v1. Fields can only be added, never removed or renamed.

## 1. Top level

```ts
Report = {
  schema: "agentic-analytics.report/v1",
  job_id: string,
  generated_at: string,          // ISO 8601
  engine: { version: string, models: { role: "planner"|"extractor"|"judge"|"embedder"|"reranker", provider: string, model: string }[] },
  period: { from: string, to: string, grain: "day"|"week"|"month"|"quarter"|"year" },
  objective: { text: string, source: "user"|"default" },     // business goal used to rank decisions
  sources: Source[],
  metrics: MetricDef[],          // confirmed or assumed definitions actually used
  assumptions: Assumption[],     // anything not confirmed by the user
  data_quality: QualityIssue[],
  summary: { headline: string, bullets: Claim[],            // ≤ 5 bullets
             no_numbers?: "files_rejected"|"no_table"|"headers_not_recognised"|"no_dates"|"all_dates_future"|"files_not_added" },  // additive (pre-tag 1), see below
  findings: Finding[],
  recommendations: Recommendation[],
  recommendations_note?: "step_failed"|"none_passed"|"no_model",       // additive (pre-tag 3), see below
  open_questions: OpenQuestion[],
  facts: Fact[],                 // every number referenced anywhere
  verification: VerificationSummary,
  evidence?: Evidence[],        // additive (M1): source excerpts the HTML shows offline, see §5a
  // additive (M15), see §5b; each is optional, so every v1 report stays valid
  roles?: ColumnRole[],
  table_kinds?: TableKind[],
  business_model?: BusinessModel,
  scorecard?: Scorecard,
  concentration?: Concentration[],
  analyses_not_run?: NotRun[]
}
```

## 2. Provenance

```ts
Source = {
  id: string,                    // "S1"
  file: string, sha256: string,
  kind: "table"|"document"|"email"|"web",
  external: boolean,             // true only for web
  locator: TableLocator | DocLocator | WebLocator
}
TableLocator = { sheet?: string, range: string /* A1 e.g. "A3:F120" */, table_id: string }
DocLocator   = { page?: number, section?: string, char_start: number, char_end: number }
WebLocator   = { url: string, title: string, fetched_at: string }

Citation = { source_id: string, rows?: number[], cells?: string[], quote?: string /* ≤ 300 chars, docs/web only */ }
```

## 3. Facts (the only place numbers live)

```ts
Fact = {
  id: string,                    // "N12"
  label: string,                 // "revenue_change_pct_2026-04_vs_2026-03"
  value: number,
  unit: "currency"|"percent"|"count"|"ratio"|"days"|"other",
  currency?: string,             // ISO 4217
  scale?: "thousand"|"million"|"billion", // money only: the scale the source header states; `value` stays as in the file, never multiplied
  metric_id?: string,            // MetricDef.id this fact measures
  computation: { kind: "sql"|"function", sql?: string, params?: Record<string, unknown>, fn?: string, inputs?: string[] /* fact ids */ },
  citations: Citation[],         // input rows
  verified: boolean
}
```

Every number shown in any text field must appear as `{{N12}}`-style placeholders in the draft. The renderer substitutes formatted values. Free numerals in model text fail verification. The only exceptions are dates and quoted source text.

## 4. Claims, findings, recommendations

```ts
Claim = {
  text: string,                  // may contain {{fact_id}} placeholders
  facts: string[],
  citations: Citation[],
  causal_grade?: "observed"|"correlated"|"document_supported"|"intervention_supported",
  verified: boolean
}

Finding = {
  id: string,                    // "F1"
  type: "regression"|"improvement"|"anomaly"|"trend_break"|"concentration_risk"|"data_quality"|"benchmark_gap",
  severity: "high"|"medium"|"low",
  title: string,
  claims: Claim[],
  drivers?: { label: string, fact: string, share_of_change: string /* fact id */ }[],
  method: string,                // analysis-library method id, e.g. "pvm.v1"
  confidence: "high"|"medium"|"low",
  confidence_reasons: string[],
  assumptions: string[]          // Assumption ids
}

Recommendation = {
  id: string,                    // "R1"
  action: string,
  because: string[],             // Finding ids (≥1)
  rationale: Claim[],
  impact: { metric_id: string, low: string, high: string /* fact ids */, horizon: string, method: string, inputs: string[] },
  confidence: "high"|"medium"|"low",
  effort: "low"|"medium"|"high",
  risk: string,
  check: { metric_id: string, comparator: ">="|"<="|"between", threshold: string /* fact id */, by: string /* ISO date */ },
  not_advised?: string
}

OpenQuestion = { id: string, question: string, why_it_matters: string, would_change: string[] /* finding/rec ids */ }
Assumption   = { id: string, text: string, affects: string[], caveat?: "nominal"|"seasonal" /* the engine's fixed caveats, below */ }
QualityIssue = { id: string, kind: string, severity: "high"|"medium"|"low", description: string, citations: Citation[] }
```
**Engine caveats (backtest pre-tag 5).** Two fixed one-line assumptions are added by code (`packages/agent/src/caveats.ts`, called from `buildDraft`), each linked to the findings it qualifies through `affects` and the finding's `assumptions`: "Amounts are nominal, as in the files; they are not adjusted for inflation." once per report, when a code-built claim of a finding cites a money (`currency`) fact (a before and after, a change, a trend slope); and "December often differs from other months because of the season; compare it with December of last year." once per report, for each finding whose code-built before/after claim compares two consecutive months at month grain with December the later one. They carry no numerals; the periods come from the claim's facts, not from the text. Only the claims code builds (`observedClaim`, `decompositionClaims`) decide either; a model claim never does, however it is graded. These two carry `caveat` (`nominal` or `seasonal`; additive and optional, no new schema version), which readers use instead of matching text: the HTML lists a finding's caveats first in its "Assumes" (seasonal, then nominal); the plain-text summary prints `  Note: <seasonal caveat>` under each listed finding that carries it and the nominal caveat once after the findings; VERIFY removes a caveat left with no finding to affect (other assumptions are kept as they are).


**`summary.no_numbers`** (additive, optional; the schema stays `agentic-analytics.report/v1`). Set by code when no metric was computed (no fact carries a `metric_id`). The reason is deterministic: `files_rejected` (no source was registered and some file was not read), `no_table` (no table was found, or only documents), `headers_not_recognised` (tables exist, but no metric could be drafted from their headers: no date and amount), `no_dates` (tables exist, and none has a date column or a period; the text says to export the list of sales, one row a sale, instead of a totals report), `all_dates_future` (tables exist, and no date of a table falls in a whole period before the job's `today` (every date is after it, or the only dates before it share today's period with later ones), so none counts as history: "no date falls in a whole period before today's date (check the date the job ran as, or the dates)"). The headline is then written by code ("No numbers could be read from these files: <reason>.") and never says "No material changes", which is kept for jobs that did read numbers. The period of such a job may be the placeholder `0000`–`9999`, or the span of dates profiling saw; the HTML report shows "no period" for any no-numbers report. A rejected file next to another reason adds "; some files were not read". The plain-text summary adds a "Read: <file> (<kind>), …" line (names and kinds only, no counts). The model stages that have nothing to work on make no model call.

**`recommendations_note`** (additive, optional; the schema stays `agentic-analytics.report/v1`). Set by code when the report has findings and no recommendation shipped, so an empty Recommendations section is never silent. `step_failed`: the step that drafts actions returned no valid answer (after the validation retries) or its request did not fit the input budget. `no_model`: the job was asked to run without a model (`numbers_only`). `none_passed`: candidates came back but none survived DECIDE's rules or VERIFY. Never set when a recommendation shipped, when there are no findings, or when `summary.no_numbers` is set. The HTML shows a line under "Recommendations" and the plain-text summary one line under "Recommendations:", both written by code ("No recommendation could be produced: the step that drafts actions did not return a valid result. The findings above still stand." / "Recommendations were drafted but none passed the checks. The findings above still stand."); the raw validation message stays in `verification.claims_dropped`, which is unchanged.

## 5. Verification summary

```ts
VerificationSummary = {
  numbers_checked: number, numbers_mismatched: number,        // must be 0 to ship
  rederived_metrics: number, rederivation_mismatches: number,
  definition_violations: number,
  citations_checked: number, citations_unsupported: number,
  claims_dropped: { claim: string, reason: string }[],
  claims_downgraded: { claim: string, from: string, to: string, reason: string }[]
}
```

## 5a. Metric definitions and evidence (additive in M1)

```ts
// report.metrics: the metric YAML definition (metric-layer.md §1) plus what the user saw and the compiled SQL
ReportMetric = MetricDef & { plain: string /* plain-language rendering */, sql: string }

// report.evidence (optional): excerpts of cited sources, copied verbatim, never computed
Evidence = { source_id: string, kind: "table", columns: { letter: string, name: string }[], rows: { row: number, cells: (string|number|null)[] }[] }
         | { source_id: string, kind: "text", page?: number, section?: string, char_start: number, text: string }
```

Integrity rules beyond the JSON Schema (`checkReportIntegrity`): ids are unique; every `{{N…}}` placeholder and every fact-id field points at an existing fact; placeholders in a claim are listed in `claim.facts`; citations, metric ids, assumption ids, `because` and `would_change` ids resolve; every human-readable text field (headline, titles, claims, actions, `not_advised`, risks, horizons, confidence reasons, driver labels, data-quality descriptions, open questions, assumptions) has no numerals except placeholders, dates and quoted source text — this is §3's rule applied mechanically. Only `verification.claims_dropped/claims_downgraded` are exempt, because they quote rejected text verbatim.

Prose states a decline as a magnitude: "Revenue fell {{N14}}" where N14 is `abs` of the signed change, never a signed value after "fell".

## 5b. Business semantics, scorecard and analyses not run (additive in M15)

These fields are specified here before the code. Each one lands with its PR, in Zod (`packages/schema/src/report.ts`) with the JSON Schema regenerated: `roles`, `table_kinds` and `business_model` in PR 5, `concentration` in PR 9, `scorecard` and `analyses_not_run` in PR 10. All are optional, and nothing is renamed or removed, so the schema stays `agentic-analytics.report/v1`.

```ts
// semantics §1–§2: one entry per column that has a role (columns with role "none" are left out)
ColumnRole = {
  table_id: string, column: string,
  role: Role,                               // the vocabulary in semantics §1 (a Zod enum)
  status: "confirmed"|"assumed",
  source: "detector"|"model"|"user",
  evidence: RoleEvidence[],
  assumption?: string                       // Assumption id, when assumed and read by an analysis (M15 PR 6: "Column “Std cost” read as unit cost."; confirmed roles have none)
}
RoleEvidence = { kind: "name"|"type"|"pattern"|"identity"|"tie_break"|"user", text: string, fact?: string /* identity rate fact id */ }

// semantics §3
TableKind = { table_id: string, kind: "sales_lines"|"invoices"|"bills"|"inventory_snapshot"|"bank_cash"|"budget_plan"|"period_summary"|"other",
              evidence: string[] /* the roles that matched */ }

// semantics §4: always an assumption, never a number
BusinessModel = { model: "retail"|"wholesale"|"subscription"|"services"|"unknown", status: "confirmed"|"assumed",
                  assumption: string /* Assumption id */, signals: { text: string, fact?: string }[] }

// analysis-library §12
Scorecard = { period: string, rows: ScorecardRow[] }
ScorecardRow = {
  metric_id: string,
  value: string,                                            // fact id
  vs_base: { method: "previous_period"|"trailing_mean_3", periods: string[], change: string, change_pct?: string } | { na: NotRunReason },
  yoy: { period: string, change: string, change_pct?: string } | { na: NotRunReason },
  material: boolean | null,                                 // null with fewer than 6 periods (no noise band)
  materiality_inputs?: { band?: string, mean: string }      // fact ids V2 recomputes `material` from
}

// analysis-library §11: one entry per (metric, dimension)
Concentration = {
  metric_id: string, dimension: string /* entity or role, §14 */, column: string,
  pareto: { window: "ttm"|"ttm_prev", from: string, to: string,
            classes: { class: "A"|"B"|"C", count: string, value: string, share: string }[],   // fact ids
            members: string, largest?: { name: string, value: string, share: string }[],              // at most five, trailing year only
            nonpositive_count?: string, nonpositive_value?: string, unkeyed_value?: string }[],
  shares: { period: string, top1?: string, top3?: string, top5?: string, top10?: string, hhi: string }[],
  trend?: { hhi_slope: string, hhi_p: string, top1_slope?: string, top1_p?: string },
  dependence?: string                                         // Finding id of a dependence.v1 finding
}

// analysis-library §13: no numbers, so V1's free-numeral rule applies to `reason`
NotRunReason = "no_cost_role"|"no_quantity_role"|"no_price_role"|"no_item_dimension"|"no_variable_cost"|"no_dimension"
             | "too_few_periods"|"grain_not_comparable"|"no_order_id"|"no_customer_role"|"no_refund_role"
             | "no_discount_role"|"no_status_role"|"no_history"|"no_amount_role"
NotRun = { analysis: string, reason_code: NotRunReason, reason: string, needs: string[] }
```

**Integrity (`checkReportIntegrity`) gains:**

- every fact id in these fields resolves;
- every `ColumnRole.table_id` names a source's table;
- every `assumption` id resolves;
- `scorecard.rows[].metric_id` resolves to `report.metrics`;
- `reason`, `RoleEvidence.text` and `signals[].text` are human-readable text fields with no free numerals (§5a).

Role scores are not in the report: they rank candidates inside the detector (semantics §6).

**As built (PR 5, `roles`, `table_kinds`, `business_model`).** Zod in `packages/schema/src/report.ts` (`ColumnRole`, `TableKind`, `BusinessModel`, `COLUMN_ROLES`, `TABLE_KINDS`); the JSON Schema is regenerated and `report.roles` etc. are optional. `ColumnRole.role` excludes `none`. `checkReportIntegrity` checks that role and kind `table_id`s are sources, that evidence and signal facts and the business-model assumption resolve, and that evidence and signal texts have no free numerals. `ColumnRole.assumption` is not filled yet (PR 6 attaches an assumption to each role an analysis reads). The HTML report shows a "Column roles and table kinds" section after the metric definitions (the business model, each table's kind, each role with its status and evidence, with the identity rate a clickable number). An assumption with an empty `affects` prints no "Affects" clause.

**As built (PR 10, `scorecard`, `concentration`, `analyses_not_run`).** Zod in `packages/schema/src/report.ts` (`Scorecard`, `ScorecardRow`, `Concentration`, `NotRun`, `NOT_RUN_REASONS`), JSON Schema regenerated. `concentration` landed here, not in PR 9 as planned above. As built:

- `Concentration.shares[].period` is the window's label suffix: a period (`2026-06`), `ttm`, or a calendar year (`2019`); the per-period HHI and top-1 facts behind the trend are listed too.
- `checkReportIntegrity` resolves every fact id of the scorecard and concentration, the scorecard's and concentration's `metric_id`, and a concentration entry's `dependence` finding, and applies the free-numeral rule to `analyses_not_run[].reason`.
- The draft report carries every fact the sections name (with their inputs), so a report now holds the scorecard's point facts for every period of each row's series and the concentration pack's facts, all re-checked by V2.
- The HTML shows the scorecard after the data-quality banner, the concentration section after the recommendations, and "Analyses not run" after the open questions, as the order below says.

## 5c. Chart data (additive)

A chart shows only numbers the report already proves, so each point is a period and a fact id. The renderer never reads a period out of a fact's label.

```ts
FactSeries = { period: string, fact: string }[]             // oldest first, at most the last 36 points
Finding.series?: FactSeries                                 // the finding's metric, or its member's, up to the last period
Finding.drivers_total?: string                              // fact id: the whole change `drivers` split
ScorecardRow.series?: FactSeries                            // the row's metric
```

`checkReportIntegrity` resolves every fact id in them. A period without a value has no point, so a chart may have gaps. A table excerpt's column built from several sheet columns (months across the sheet) has no `letter`.

## 5d. Overview (additive)

The first screen of a sales report (`overview`, analysis-library §12a): the total, the last period against the one before, who and what moved it, whom to call, and what was counted. Every number is a fact id.

```ts
Overview.total?: string                 // the metric over every period of the report
Overview.base?: string                  // absent with one period: `by` then lists the largest, without `before` and `change`
Overview.gaps?: string[]                // periods between the first and the last with no sale in the files
Overview.not_counted?: { file, first, last }[]   // files with sales of their own that no figure here holds
Overview.files?: { source_id, total, first?, last? }[]   // what each file adds to the total, when there are several
```

`checkReportIntegrity` resolves every id, and holds a file's `source_id` to a source of the report.

Said from it by code, in the owner's words (owner test of 2026-12-31): under "What changed", the largest fall of a customer and of a product when no finding names it; in the opening, that the files name no currency when the metric's is unknown, and which files were sent twice and counted once.

## 6. HTML report requirements

- **One self-contained file.** Inline CSS and JS, no external requests, works offline. Its content security policy allows only its own script, by hash, and loads nothing.
- **Order:** the headline as the page's title with the first finding's amounts under it and the other findings as a list, a warning for high-severity data-quality issues, the scorecard, findings, recommendations (left out in a report made without a model: "What would make this report better" says one can be connected), concentration (when it ran), open questions, then one closed part, "How this report was made": the other data-quality notes, analyses not run, assumptions, metric definitions with column roles and table kinds, sources and the verification panel. A section with nothing to show is left out. A summary bullet that repeats a finding's claim word for word is shown as a link to the finding.
- **Charts** (§5c): a small line on each scorecard tile, a trend per finding with the compared values marked and the same periods a year earlier behind it (three pairs or more), driver bars on one shared scale, and the shares behind concentration.
  - Every number on a chart is a fact's own value: the scale is labelled by the highest and lowest points, never by round ticks. Bar and line geometry may be computed; a computed remainder is drawn and named, without a number.
  - The horizontal axis is the calendar. A line breaks where the gap is wider than the series' usual step (the year-ago line takes the main series' step); a value alone between two gaps is a dot.
  - Only the two values a claim compares are marked; one the chart does not reach is not stood in for by another.
  - Labels on the chart drop decimals from a thousand up, and the gutter and label spacing are sized for the larger phone text. A share's colour belongs to its class.
  - Each point opens its fact, and a table of the same numbers sits under each trend. Charts are server-rendered SVG, so they show without JavaScript.
  - The noise band measures movement between periods, not a level, so it is never shaded around the line.
  - A trend's scale starts at zero, so the height of a fall is its real size. One series of up to 24 periods with no value below zero is drawn as bars; with last year behind it, more periods or a value below zero it is a line.
- **Plain words:** a period is shown as a reader says it (`2025-11` → Nov 2025, `2026-Q2` → Q2 2026) at display time only; the stored text and names in quotation marks stay as written. The source column stays shut until a number or citation is clicked.
- **Named, not only counted:** the concentration section lists the largest members by name with their value and share. Each is a fact with its member in `computation.params.stat.member`; V2 recomputes the rank and refuses another member's name, and report integrity holds the shown name to it.
- **Baselines are named:** a scorecard change says which period, or which three, it is measured against.
- **Clicking a number** shows its computation (SQL, inputs, definition).
- **Clicking a citation** shows the source:
  - table citations render the cited rows with the cells highlighted, and say so when the excerpt holds only some of them;
  - document citations show the quoted span with page;
  - web citations show title, URL and fetch date with an **External** badge.
- **What was counted:** with several files, a table names each with its months and its total, and a sentence names the months that no file has.
- **Tiles:** a scorecard row with the same unit and the same value in every period as an earlier one (the headline metric counts as the first) is not drawn again; it stays in the JSON.
- **Accessibility and print:** one light theme, keyboard navigation, WCAG AA contrast (4.5:1 for text on a segment, 3:1 for chart marks), print-friendly CSS. Print shows what the screen shows: a part the reader opened prints in full (numbers tables unclipped), a closed one is left out, and each finding keeps its line on how sure it is. Closing the number panel returns the focus to what opened it.
- **Visual reference:** the input-output section of `docs/assets/blueprint.html`.

## 7. Fixtures

- `packages/schema/test/fixtures/report.coffee-roaster.json` is a full valid example that mirrors the blueprint. It is used by renderer tests and docs. It is generated from the `evals/datasets/coffee-roaster-v1` ground truth (`build:golden-report`), so every number in it is computed, not typed.
- Schema drift: `bun run check` regenerates the JSON Schema and fails if it differs from the committed file without a schema-version note.
