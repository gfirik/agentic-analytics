// Chart geometry (report-schema §5c): where a point is drawn. Nothing here produces a number the reader sees.

const DAY_MS = 86_400_000;

/** Where a period lies on the calendar axis, in periods of its own grain. A label that is no known period has none. */
export function periodIndex(period: string): number | undefined {
  const year = /^(\d{4})$/.exec(period);
  if (year) return Number(year[1]);
  const quarter = /^(\d{4})-Q([1-4])$/.exec(period);
  if (quarter) return Number(quarter[1]) * 4 + Number(quarter[2]) - 1;
  const month = /^(\d{4})-(\d{2})$/.exec(period);
  if (month) return Number(month[1]) * 12 + Number(month[2]) - 1;
  const week = /^(\d{4})-W(\d{2})$/.exec(period);
  if (week) {
    // Week 1 holds January 4; whole weeks since a fixed Monday, so 52- and 53-week years both join up.
    const jan4 = Date.UTC(Number(week[1]), 0, 4);
    const monday = jan4 - ((new Date(jan4).getUTCDay() || 7) - 1) * DAY_MS;
    return Math.round(monday / (7 * DAY_MS)) + Number(week[2]) - 1;
  }
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(period);
  if (day) return Math.round(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3])) / DAY_MS);
  return undefined;
}

/** Periods in a year at the grain of `period`; none for days and weeks, which the engine doesn't compare by year. */
export function yearLength(period: string): number | undefined {
  if (/^\d{4}$/.test(period)) return 1;
  if (/^\d{4}-Q[1-4]$/.test(period)) return 4;
  if (/^\d{4}-\d{2}$/.test(period)) return 12;
  return undefined;
}

export interface Spot {
  readonly at: number;
  readonly value: number;
}

/** The usual distance between a series' neighbouring points, in periods: the median step, the lower of two middles. */
export function usualStep(spots: readonly Spot[]): number {
  const steps = spots
    .slice(1)
    .map((s, i) => s.at - (spots[i]?.at ?? 0))
    .sort((a, b) => a - b);
  return steps[Math.floor((steps.length - 1) / 2)] ?? 1;
}

/**
 * Runs of points to join with a line. A gap wider than the usual step breaks it: no line over missing periods.
 * A line drawn from part of a series (a year earlier) takes the step of the whole one.
 */
export function runs<T extends Spot>(spots: readonly T[], usual = usualStep(spots)): T[][] {
  const out: T[][] = [];
  for (const s of spots) {
    const run = out.at(-1);
    const last = run?.at(-1);
    if (run && last && s.at - last.at <= usual) run.push(s);
    else out.push([s]);
  }
  return out;
}

/** Chart text size, in drawing units, at phone width, where the drawing is small and its text is set larger. */
export const PHONE_TEXT = 23;

/** A generous width for a short label in a system font, for laying out what can't be measured on the server. */
export const textWidth = (text: string, size: number): number => [...text].reduce((w, c) => w + (/[ .,:]/.test(c) ? 0.32 : 0.62), 0) * size;

/** A linear map from [min, max] to [from, to]; a flat domain lands in the middle. */
export function scale(min: number, max: number, from: number, to: number): (v: number) => number {
  return (v) => (max > min ? from + ((v - min) / (max - min)) * (to - from) : (from + to) / 2);
}

/** An SVG path through the points of one run; a single point is a dot, not a path. */
export function linePath<T extends Spot>(run: readonly T[], x: (at: number) => number, y: (v: number) => number): string {
  return run.length < 2 ? "" : run.map((s, i) => `${i ? "L" : "M"}${x(s.at).toFixed(1)} ${y(s.value).toFixed(1)}`).join("");
}

/**
 * A smooth path through the points of one run that never rises above or falls below them: a monotone cubic
 * (Fritsch–Carlson), flat at every turn, so the curve shows no high or low the numbers don't have.
 */
export function curvePath<T extends Spot>(run: readonly T[], x: (at: number) => number, y: (v: number) => number): string {
  if (run.length < 2) return "";
  const p = run.map((s) => [x(s.at), y(s.value)] as const);
  const slope = p.slice(1).map((q, i) => (q[1] - (p[i]?.[1] ?? 0)) / (q[0] - (p[i]?.[0] ?? 0)));
  const at = p.map((_, i) => {
    const [a, b] = [slope[i - 1], slope[i]];
    if (a === undefined || b === undefined) return a ?? b ?? 0;
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  return p.reduce((d, q, i) => {
    const from = p[i - 1];
    if (!from) return `M${q[0].toFixed(1)} ${q[1].toFixed(1)}`;
    const h = (q[0] - from[0]) / 3;
    const n = (v: number) => v.toFixed(1);
    return `${d}C${n(from[0] + h)} ${n(from[1] + (at[i - 1] ?? 0) * h)} ${n(q[0] - h)} ${n(q[1] - (at[i] ?? 0) * h)} ${n(q[0])} ${n(q[1])}`;
  }, "");
}
