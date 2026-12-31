export { type DecimalSeparator, decimalEvidence, detectCurrency, type ParsedNumber, parseNumber } from "@agentic-analytics/ingest";
export { namesMonths } from "./date-parts.ts";
export {
  type DateOrder,
  type DateOrderDecision,
  dateOrderEvidence,
  detectDateOrder,
  monthNumber,
  type ParsedDate,
  parseDate,
  serialToDate,
} from "./dates.ts";
export {
  ASSUME_BELOW,
  type Entity,
  type EntityKind,
  type EntityLink,
  entityKind,
  MATCH_THRESHOLD,
  matchEntities,
  normalizeEntity,
  sameNumbers,
  tokenOverlap,
} from "./entities.ts";
export { type HeaderUnits, headerUnits, isUnitWord, type Scale, unitWords } from "./header-units.ts";
export { type FileGroup, inRange, type ProfileOptions, type ProfileSummary, profileJob } from "./job.ts";
export { columnNames, snakeCase, transliterate } from "./names.ts";
export {
  type ColumnIssue,
  type Grain,
  inferColumn,
  type NormalizeResult,
  normalizeCell,
  normalizeTable,
  periodOf,
  yearMonthOf,
} from "./normalize.ts";
export { COMPLETE_SHARE, cutoffPeriod, partialLastMonth, previousMonth } from "./periods.ts";
export * from "./roles/index.ts";
export { type RuleIssue, type RuleOptions, runRules } from "./rules.ts";
export { type FileRole, fileRole, type NotAddedReason, type SameColumnsChoice } from "./same-columns.ts";
export { type ColumnProfile, profileTable, type TableProfile } from "./stats.ts";
