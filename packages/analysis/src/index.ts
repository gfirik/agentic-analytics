export { countWobble, materiality, relativeChangePct } from "./baselines.ts";
export { concentrationFacts } from "./concentration-query.ts";
export type { ConcentrationEntry } from "./concentration-section.ts";
export { pvm, rateMix } from "./decompose.ts";
export { COST_BOUNDS, SCENARIO_BOUNDS } from "./impact.ts";
export { COST_ROLES } from "./not-run.ts";
export { CONCENTRATION_PARTS, curve, type Member, PARETO_PARTS, RANK_PARTS, rankOf, type StatPart, statValue } from "./pareto.ts";
export { persistFacts } from "./persist.sql.ts";
export { type MarginEffect, marginEffect } from "./pvm-margin.ts";
export { type AnalysisResult, analyzeJob, type StoredDecomposition, type StoredInsight } from "./runner.ts";
export {
  benchmarkFacts,
  drillDown,
  externalFacts,
  loadAnalysis,
  nextFactNumber,
  parseQuotedRange,
  readFacts,
  type ScenarioRequest,
  scenarioFacts,
} from "./slice.ts";
export { hhi, MAD_SCALE, mad, mannKendall, mean, outlierZ, theilSen } from "./stats.ts";
