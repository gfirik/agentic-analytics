// Baselines, noise band and materiality (docs/specs/analysis-library.md §2).
import type { Grain } from "@agentic-analytics/metrics";
import { MAD_SCALE, mad, mean } from "./stats.ts";
import type { Point } from "./types.ts";
import { yearAgoPoint } from "./windows.ts";

export type { Grain };
export type BaselineMethod = "same_period_last_year" | "previous_period" | "trailing_mean_3";

export interface Baseline {
  readonly method: BaselineMethod;
  readonly value: number;
  /** Periods the baseline is computed from. */
  readonly periods: readonly string[];
}

/** Minimum periods per test (spec §2 table). */
export const MIN_PERIODS = { trend: 4, anomaly: 6, yoy_months: 13, break_side: 3, mad_band: 6 } as const;

/**
 * The first baseline that applies (spec §2): same period last year (the calendar month 12 months back, so the history
 * spans 13+ months), else the previous period, else the trailing mean of the last 3 periods. `i` is the index of the
 * target point. With `sameLastYear: false` the first rule is skipped.
 */
export function chooseBaseline(
  points: readonly Point[],
  i: number,
  grain: Grain = "month",
  options: { readonly sameLastYear?: boolean } = {},
): Baseline | undefined {
  // The scorecard (§12) has its own year-on-year column, so its baseline starts at the previous period.
  // Year-over-year is a monthly baseline only; other grains go straight to the previous period.
  const target = points[i];
  const yearAgo = grain === "month" && options.sameLastYear !== false && target ? yearAgoPoint(points, target.period, grain) : undefined;
  if (yearAgo) return { method: "same_period_last_year", value: yearAgo.value, periods: [yearAgo.period] };
  const prev = points[i - 1];
  if (prev && Number.isFinite(prev.value)) return { method: "previous_period", value: prev.value, periods: [prev.period] };
  // The previous period is unknown here, so "the last 3 periods" means the last 3 with a value, looking back at
  // most 6 periods (a window that ends at i − 1 would always contain the missing point and never apply).
  const trailing = points
    .slice(Math.max(0, i - 6), i)
    .filter((p) => Number.isFinite(p.value))
    .slice(-3);
  if (trailing.length === 3)
    return { method: "trailing_mean_3", value: mean(trailing.map((p) => p.value)), periods: trailing.map((p) => p.period) };
  return undefined;
}

/**
 * Noise band for a change: 2 × 1.4826 × MAD of the series' other period-over-period changes (the change
 * being tested is left out so it can't widen its own band). Needs 6+ periods; otherwise undefined.
 */
export function noiseBand(points: readonly Point[], excludeChangeAt?: number): number | undefined {
  if (points.filter((p) => Number.isFinite(p.value)).length < MIN_PERIODS.mad_band) return undefined;
  const changes: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const c = (points[i] as Point).value - (points[i - 1] as Point).value;
    if (i !== excludeChangeAt && Number.isFinite(c)) changes.push(c);
  }
  if (changes.length === 0) return undefined;
  return 2 * MAD_SCALE * mad(changes);
}

/** The change as a percent of |base|, for materiality tests only (never a fact); NaN from 0. */
export const relativeChangePct = (change: number, base: number): number => (base !== 0 ? (change / Math.abs(base)) * 100 : Number.NaN);

export interface Materiality {
  readonly material: boolean;
  /** null when there was no MAD band (fewer than 6 periods). */
  readonly passesBand: boolean | null;
  readonly passesPct: boolean;
  readonly passesAbs: boolean;
  /** Fewer than 6 periods: no MAD band, so confidence is capped at medium. */
  readonly confidenceCap?: "medium";
}

export interface MaterialityOptions {
  /** Minimum |Δ%| (spec default 5). */
  readonly minPct?: number;
  /** Minimum |Δ| as a share of the series mean (spec default 1%). */
  readonly minAbsShare?: number;
  /** Minimum |Δ| in the metric's own unit (see `countWobble`; default 0). */
  readonly minAbs?: number;
}

/**
 * How far a count moves by chance: about the square root of itself (a Poisson count's standard deviation). 12 customers
 * one month and 10 the next is not news, however steady the months before were. Other units have no such floor.
 */
export function countWobble(unit: string, before: number): number {
  return unit === "count" ? Math.sqrt(Math.abs(before)) : 0;
}

/** A change is material only when it clears the noise band, the % threshold and the absolute threshold. */
export function materiality(
  delta: number,
  deltaPct: number,
  band: number | undefined,
  seriesMean: number,
  options: MaterialityOptions = {},
): Materiality {
  const passesBand = band === undefined ? null : Math.abs(delta) > band;
  const passesPct = Number.isFinite(deltaPct) && Math.abs(deltaPct) >= (options.minPct ?? 5);
  const passesAbs = Math.abs(delta) >= Math.max((options.minAbsShare ?? 0.01) * Math.abs(seriesMean), options.minAbs ?? 0);
  return {
    material: passesBand !== false && passesPct && passesAbs,
    passesBand,
    passesPct,
    passesAbs,
    ...(band === undefined ? { confidenceCap: "medium" as const } : {}),
  };
}
