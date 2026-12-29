// Statistics used by the analysis library (docs/specs/analysis-library.md §2–3). Pure, deterministic,
// no I/O. Every function has a hand-computed test.

export function mean(xs: readonly number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : Number.NaN;
}

export function median(xs: readonly number[]): number {
  if (!xs.length) return Number.NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

/** Median absolute deviation (unscaled). */
export function mad(xs: readonly number[]): number {
  const m = median(xs);
  return median(xs.map((x) => Math.abs(x - m)));
}

/** MAD scaled to a normal standard deviation (×1.4826). */
export const MAD_SCALE = 1.4826;

/** (x − median) / (1.4826 · MAD); NaN when MAD is 0. */
export function robustZ(x: number, center: number, madValue: number): number {
  return madValue > 0 ? (x - center) / (MAD_SCALE * madValue) : Number.NaN;
}

/** Mean absolute deviation × this is a normal standard deviation: the stand-in for the scale when the MAD is 0. */
export const MEAN_AD_SCALE = 1.2533;

/**
 * How unusual `x` is against `others` (analysis-library §3): (x − median) / (1.4826 · MAD). When the MAD is 0 (most
 * values are the same), the scale is 1.2533 × the mean absolute deviation from the median. NaN when the others don't
 * spread at all: there is no finite score then. A spread within float noise counts as none.
 */
export function outlierZ(x: number, others: readonly number[]): number {
  const center = median(others);
  const noise = 1e-9 * Math.max(1, Math.abs(center), Math.abs(x));
  let scale = MAD_SCALE * mad(others);
  if (scale <= noise) scale = MEAN_AD_SCALE * mean(others.map((v) => Math.abs(v - center)));
  return scale > noise ? (x - center) / scale : Number.NaN;
}

/** Sum of squared residuals around the least-squares line through (0, y0), (1, y1), …. */
export function lineSse(ys: readonly number[]): number {
  const x0 = (ys.length - 1) / 2;
  const y0 = mean(ys);
  let sxy = 0;
  let sxx = 0;
  for (const [i, y] of ys.entries()) {
    sxy += (i - x0) * (y - y0);
    sxx += (i - x0) ** 2;
  }
  const slope = sxx > 0 ? sxy / sxx : 0;
  return ys.reduce((a, y, i) => a + (y - y0 - slope * (i - x0)) ** 2, 0);
}

/** Theil–Sen slope: the median of all pairwise slopes (x_j − x_i) / (j − i), per period. */
export function theilSen(ys: readonly number[]): number {
  const slopes: number[] = [];
  for (let i = 0; i < ys.length; i++)
    for (let j = i + 1; j < ys.length; j++) slopes.push(((ys[j] as number) - (ys[i] as number)) / (j - i));
  return median(slopes);
}

/** Standard normal CDF via Abramowitz–Stegun 7.1.26 (|error| < 1.5e-7). */
export function normalCdf(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

export interface MannKendall {
  readonly s: number;
  readonly variance: number;
  readonly z: number;
  /** Two-sided p-value (normal approximation with tie correction). */
  readonly p: number;
}

/** Mann–Kendall trend test: S = Σ sign(x_j − x_i); Var(S) with tie correction; continuity-corrected Z. */
export function mannKendall(xs: readonly number[]): MannKendall {
  const n = xs.length;
  let s = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) s += Math.sign((xs[j] as number) - (xs[i] as number));
  const ties = new Map<number, number>();
  for (const x of xs) ties.set(x, (ties.get(x) ?? 0) + 1);
  let tieTerm = 0;
  for (const t of ties.values()) if (t > 1) tieTerm += t * (t - 1) * (2 * t + 5);
  const variance = (n * (n - 1) * (2 * n + 5) - tieTerm) / 18;
  const z = variance > 0 ? (s > 0 ? (s - 1) / Math.sqrt(variance) : s < 0 ? (s + 1) / Math.sqrt(variance) : 0) : 0;
  return { s, variance, z, p: 2 * (1 - normalCdf(Math.abs(z))) };
}

/** Herfindahl–Hirschman index of shares (fractions summing to 1). */
export function hhi(shares: readonly number[]): number {
  return shares.reduce((a, s) => a + s * s, 0);
}

/** Sum of squared errors around the mean. */
export function sse(xs: readonly number[]): number {
  const m = mean(xs);
  return xs.reduce((a, x) => a + (x - m) ** 2, 0);
}
