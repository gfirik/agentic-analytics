# @agentic-analytics/report

Renders a report v1 (`report.json`) to one self-contained `report.html`: React server-side rendering, inline CSS and a small inline script, no external requests.

- **Spec:** docs/specs/report-schema.md §6. Visual reference: docs/assets/blueprint.html §02.
- **Status:** shipped (M1 renderer, finished with the doors in M10).

## Public API

- `recommendationsNote(report)`: the code-written line shown where recommendations would be when `recommendations_note` is set (HTML and summary).
- `reportSummaryText(report, { findings?, recommendations? })`: headline, top findings and recommendations, the files that were not read ("Files not read:", one line each, from the data-quality kinds in `FILE_NOT_READ_KINDS`), a `  Note:` line under each listed finding that carries the seasonal caveat (and the nominal-amounts note once after the findings, from `Assumption.caveat`), and the assumed-metrics notice as plain text, for chat-like doors. `fillPlaceholders(text, facts)` fills `{{N…}}` with formatted fact values.

| Export | Does |
|---|---|
| `renderReportHtml(report)` | Full HTML document as a string |
| `formatValue(value, unit)`, `formatFact(fact)`, `formatMetricValue(value, def)` | Display formatting (rounding for reading only; exact values stay in the computation panel). A money fact names its unit after the number: `40,896,000 USD`, `17,776,691.70 million UZS` (the scale is the header's; the value is not multiplied). |
| `formatPeriod(from, to)` | `2026-01`..`2026-06` → `Jan–Jun 2026` |
| `rowLabel(rows)` | `[2025..2039]` → `r2025–r2039`; gaps join ranges with commas; past two ranges `+N more` (the `data-rows` attribute keeps every row) |
| `formatExact(fact)` | the number panel's "Exact value": float noise dropped (`44100.000000000065` → `44100`), no grouping |
| `metricLine(metric)` | the panel's Metric line, with "(assumed)" shown once |
| `formatCell(value, header)` | A spreadsheet cell for the evidence viewer, as the owner typed it: a fraction under a rate or `%` header shows as a percentage |
| `citationLabel(citation, ctx)` | A citation's short label: `file · Sheet r12–r20`, `file p.3`, `file § Heading` or `web · host` |

What the page does:

- Opens with the headline and any high-severity data warning, then the scorecard, findings, recommendations and concentration. Data notes, assumptions, definitions, column roles, sources and the verification counts sit in one closed part at the end (report-schema §6).
- Draws charts from facts the report already holds (report-schema §5c): `src/charts/charts.tsx` is the SVG, `src/charts/geometry.ts` where a point goes. No chart shows a number that isn't a fact.
- Names facts in plain words (`src/labels.ts`); the number panel also shows the exact label.
- Page parts: `finding.tsx`, `recommendation.tsx`, `sections.tsx` (scorecard, concentration, roles), `appendix.tsx`, `evidence.tsx`, and `parts.tsx` for the number button, claims and citations.

- Every `{{N…}}` placeholder becomes a button; clicking it shows the fact's exact value, SQL or function, inputs, metric definition and citations. Escape closes it.
- Every citation is a chip; clicking it shows the source in the Evidence panel with the cited rows/cells or quoted passage highlighted. Web sources carry an **External** badge.
- Light and dark themes, keyboard focus styles, print stylesheet. Report text is escaped and written with `textContent` only.

## Example

```bash
bun run --filter @agentic-analytics/report render:fixture   # → packages/report/out/report.coffee-roaster.html
```
