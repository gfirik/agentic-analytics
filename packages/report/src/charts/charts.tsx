/** @jsxRuntime automatic */
/** @jsxImportSource react */
// The report's charts (report-schema §5c, §6): server-rendered SVG over facts the report already holds. Every number a
// chart shows is a fact's own value, so the scale is labelled by the highest and lowest points, never by round ticks.
// Each point has a full-height hit area that opens the fact, and a table of the same numbers sits under the chart.
import type { Fact, FactSeries } from "@agentic-analytics/schema";
import { formatFact, formatPeriodLabel, formatShort } from "../format.ts";
import { type Ctx, Num } from "../parts.tsx";
import { linePath, PHONE_TEXT, periodIndex, runs, type Spot, scale, textWidth, usualStep, yearLength } from "./geometry.ts";

export interface ChartPoint extends Spot {
  readonly period: string;
  readonly fact: Fact;
}

/** The points a series can draw, oldest first; undefined when fewer than `min` have a fact and a known period. */
export function chartPoints(series: FactSeries | undefined, ctx: Ctx, min = 3): ChartPoint[] | undefined {
  const points = (series ?? []).flatMap((s) => {
    const fact = ctx.facts.get(s.fact);
    const at = periodIndex(s.period);
    return fact && at !== undefined && Number.isFinite(fact.value) ? [{ at, value: fact.value, period: s.period, fact }] : [];
  });
  points.sort((a, b) => a.at - b.at);
  return points.length >= min ? points : undefined;
}

const range = (values: readonly number[]) => ({ min: Math.min(...values), max: Math.max(...values) });

interface LineProps {
  readonly spots: readonly Spot[];
  readonly x: (at: number) => number;
  readonly y: (v: number) => number;
  /** The series' usual step, when `spots` is only part of it. */
  readonly step?: number;
  readonly ago?: boolean;
}

/** A series as joined runs; a value alone between two gaps has no line to be on, so it is a dot. */
function Line({ spots, x, y, step, ago }: LineProps) {
  return runs(spots, step).map((r) =>
    r.length > 1 ? (
      <path key={r[0]?.at} className={ago ? "ln ago" : "ln"} d={linePath(r, x, y)} />
    ) : (
      r.map((p) => <circle key={p.at} className={ago ? "dot ago" : "dot"} cx={x(p.at)} cy={y(p.value)} r={3} />)
    ),
  );
}

/** A small line without axes: the shape of a metric's history, ending in a dot at the latest period. */
export function Sparkline({ points, label }: { points: readonly ChartPoint[]; label: string }) {
  const [W, H] = [160, 36];
  const { min, max } = range(points.map((p) => p.value));
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return null;
  const x = scale(first.at, last.at, 5, W - 5);
  const y = scale(min, max, H - 5, 5);
  return (
    <svg
      className="spark"
      preserveAspectRatio="xMinYMid"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`${label}, ${formatPeriodLabel(first.period)} to ${formatPeriodLabel(last.period)}`}
    >
      <Line spots={points} x={x} y={y} />
      <circle className="dot" cx={x(last.at)} cy={y(last.value)} r={4} />
    </svg>
  );
}

const [W, H] = [680, 200];
/** `left` is the narrowest gutter; longer scale labels widen it. */
const MAX_BARS = 24;
const PLOT = { left: 64, right: W - 16, top: 26, bottom: H - 26 };
/** Space between a scale label and the plot, and the least space between two labels. */
const GAP = 8;
/** How far a label on a slope stands beside its point. */
const SIDE = 4;

/** Where a label centred on `px` goes so that it stays between `from` and the drawing's right edge. */
function place(px: number, text: string, from: number) {
  const width = textWidth(text, PHONE_TEXT);
  const anchor = px - width / 2 < from ? "start" : px + width / 2 > W ? "end" : "middle";
  const start = anchor === "start" ? px : anchor === "end" ? px - width : px - width / 2;
  return { anchor, start, end: start + width } as const;
}

interface TrendProps {
  readonly points: readonly ChartPoint[];
  readonly label: string;
  /** Fact ids to mark and label: the values the finding compares. The later one carries the label. */
  readonly marks?: ReadonlySet<string>;
  readonly ctx: Ctx;
}

/** A metric over time, with the same periods a year earlier behind it when the series is long enough. */
export function TrendChart({ points, label, marks, ctx }: TrendProps) {
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return null;
  const year = yearLength(first.period);
  const byAt = new Map(points.map((p) => [p.at, p]));
  const pairs =
    year === undefined || year === 1 ? [] : points.flatMap((p) => [byAt.get(p.at - year)].flatMap((q) => (q ? [{ p, q }] : [])));
  const lastYear = pairs.length >= 3 ? pairs.map(({ p, q }) => ({ at: p.at, value: q.value, q })) : [];
  const earlier = new Map(lastYear.map((s) => [s.at, s.q]));

  const { min, max } = range(points.map((p) => p.value));
  const low = points.find((p) => p.value === min) ?? first;
  const high = points.find((p) => p.value === max) ?? last;
  // The gutter fits the longest scale label at its largest, the phone size.
  const left = Math.max(PLOT.left, Math.ceil(Math.max(...[low, high].map((p) => textWidth(formatShort(p.fact), PHONE_TEXT)))) + GAP);
  // One series of a few periods reads best as bars: a shorter bar is less money. Two series, or many periods, are lines.
  const slots = last.at - first.at + 1;
  const bars = !lastYear.length && min >= 0 && points.length > 1 && slots <= MAX_BARS;
  const pad = bars ? (PLOT.right - left) / slots / 2 : 10;
  const barWidth = Math.min(40, pad * 2 * 0.66);
  const x = scale(first.at, last.at, left + pad, PLOT.right - pad);
  // From zero, so the height of the line is the size of the amount: a scale cut at the lowest point draws a small fall as a total one.
  const y = scale(Math.min(0, min), Math.max(0, max), PLOT.bottom - 8, PLOT.top + 4);

  const marked = points.filter((p) => marks?.has(p.fact.id));
  const event = marked.at(-1);
  // Labels: the marked change, then the latest value when the two don't touch.
  // On a slope a centred label would sit on the line, so it stands on the side the line leaves free.
  const at = (p: ChartPoint) => {
    const i = points.indexOf(p);
    const above = (q: ChartPoint | undefined) => q !== undefined && q.value > p.value;
    const [before, after] = [above(points[i - 1]), above(points[i + 1])];
    const text = formatShort(p.fact);
    const px = x(p.at) + (bars || p === low || before === after ? 0 : before ? SIDE : -SIDE);
    if (px === x(p.at)) return { ...place(px, text, left), x: px };
    const width = textWidth(text, PHONE_TEXT);
    const fits = before ? px + width <= W : px - width >= left;
    if (!fits) return { ...place(x(p.at), text, left), x: x(p.at) };
    return before
      ? ({ anchor: "start", start: px, end: px + width, x: px } as const)
      : ({ anchor: "end", start: px - width, end: px, x: px } as const);
  };
  const labelled = [event, last].filter(
    (p, i, all): p is ChartPoint => p !== undefined && (i === 0 || !all[0] || at(all[0]).end + GAP < at(p).start),
  );
  const step = points.length > 1 ? (x(last.at) - x(first.at)) / (last.at - first.at) : PLOT.right - left;
  const between = event && [first, last].every((p) => Math.abs(x(event.at) - x(p.at)) > 80);
  const ticks = between ? [first, event, last] : [first, last];

  return (
    <figure className="chart">
      <figcaption>
        <span className="key cur" /> {label}
        {lastYear.length ? (
          <>
            {" "}
            <span className="key ago" /> a year earlier
          </>
        ) : null}
        {marked.length ? (
          <>
            {" "}
            <span className="key mk" /> the change described above
          </>
        ) : null}
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${label}, ${formatPeriodLabel(first.period)} to ${formatPeriodLabel(last.period)}. The numbers are in the table below.`}
      >
        {bars || min > 0 || max < 0 ? <line className="rule zero" x1={left} x2={PLOT.right} y1={y(0)} y2={y(0)} /> : null}
        {(max > min ? [high, low] : [high]).map((p) => (
          <g key={p.fact.id}>
            {bars ? null : <line className="rule" x1={left} x2={PLOT.right} y1={y(p.value)} y2={y(p.value)} />}
            {labelled.includes(p) ? null : (
              <text className="ax" x={left - GAP} y={y(p.value) + 4} textAnchor="end">
                {formatShort(p.fact)}
              </text>
            )}
          </g>
        ))}
        {ticks.map((p) => (
          <text
            key={p.period}
            className={p === first || p === last ? "ax when" : "ax when mid"}
            x={x(p.at)}
            y={H - 6}
            textAnchor={place(x(p.at), formatPeriodLabel(p.period), left).anchor}
          >
            {formatPeriodLabel(p.period)}
          </text>
        ))}
        <Line spots={lastYear} x={x} y={(v) => clamp(y(v))} step={usualStep(points)} ago />
        {bars ? (
          points.map((p) => (
            <rect
              key={p.period}
              className={p === event ? "bar mk" : marked.includes(p) ? "bar mk from" : "bar"}
              x={x(p.at) - barWidth / 2}
              y={y(p.value)}
              width={barWidth}
              height={y(0) - y(p.value)}
              rx={3}
            />
          ))
        ) : (
          <>
            <Line spots={points} x={x} y={y} />
            <circle className="dot" cx={x(last.at)} cy={y(last.value)} r={4.5} />
            {marked.map((p) => (
              <circle key={p.period} className="dot mk" cx={x(p.at)} cy={y(p.value)} r={5} />
            ))}
          </>
        )}
        {labelled.map((p) => (
          <text
            key={p.period}
            className={p === low && !bars ? "val low" : "val"}
            x={at(p).x}
            y={labelY(y(p.value), p === low && !bars)}
            textAnchor={at(p).anchor}
          >
            {formatShort(p.fact)}
          </text>
        ))}
        {points.map((p) => {
          const ago = earlier.get(p.at);
          const w = Math.max(12, step);
          return (
            // Focusable from script only, so closing the number panel can give the focus back.
            <g key={p.period} className="pt" tabIndex={-1} data-fact={p.fact.id} data-tip={tip(p, ago)}>
              <line className="cross" x1={x(p.at)} x2={x(p.at)} y1={PLOT.top} y2={PLOT.bottom} />
              <circle className="dot" cx={x(p.at)} cy={y(p.value)} r={4.5} />
              <rect x={x(p.at) - w / 2} y={PLOT.top - 20} width={w} height={PLOT.bottom - PLOT.top + 24} />
            </g>
          );
        })}
      </svg>
      <details className="numbers">
        <summary>Show the numbers</summary>
        <div className="grid">
          <table>
            <thead>
              <tr>
                <th scope="col">Period</th>
                <th scope="col">{label}</th>
                {lastYear.length ? <th scope="col">A year earlier</th> : null}
              </tr>
            </thead>
            <tbody>
              {[...points].reverse().map((p) => {
                const ago = earlier.get(p.at);
                return (
                  <tr key={p.period}>
                    <th scope="row">{formatPeriodLabel(p.period)}</th>
                    <td>
                      <Num id={p.fact.id} ctx={ctx} />
                    </td>
                    {lastYear.length ? <td>{ago ? <Num id={ago.fact.id} ctx={ctx} /> : null}</td> : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

/** Last year's values are points of the same series, so they fit its range; the clamp only guards rounding. */
const clamp = (y: number) => Math.min(PLOT.bottom, Math.max(PLOT.top, y));
/** Above the point, except under the lowest one, and never outside the plot. */
const labelY = (y: number, below: boolean) => (below ? Math.min(PLOT.bottom + 6, y + 18) : Math.max(14, y - 11));
const tip = (p: ChartPoint, ago: ChartPoint | undefined) =>
  `${formatPeriodLabel(p.period)}: ${formatFact(p.fact)}${ago ? ` · a year earlier: ${formatFact(ago.fact)}` : ""}`;

/** One driver's bar in the drivers table: right of the middle line for a rise, left for a fall, on a scale all rows share. */
export function DriverBar({ value, max }: { value: number; max: number }) {
  const width = max > 0 ? (Math.abs(value) / max) * 50 : 0;
  return (
    <span className="dbar" aria-hidden="true">
      <i className={value < 0 ? "down" : "up"} style={{ width: `${width.toFixed(1)}%` }} />
    </span>
  );
}

export interface SharePart {
  readonly name: string;
  readonly share: string;
  /** The part's colour class: it belongs to the part, so a part with nothing to draw doesn't shift the others'. */
  readonly tone: string;
}

/** Parts of one whole on a line, widths by their share facts. */
export function ShareBar({ parts, ctx }: { parts: readonly SharePart[]; ctx: Ctx }) {
  const shown = parts.flatMap((p) => {
    const f = ctx.facts.get(p.share);
    return f && f.value > 0 ? [{ ...p, f }] : [];
  });
  if (!shown.length) return null;
  return (
    <div className="sbar" role="img" aria-label={shown.map((p) => `${p.name}: ${formatFact(p.f)}`).join(", ")}>
      {shown.map((p) => (
        <span
          key={p.name}
          className={p.tone}
          tabIndex={-1}
          style={{ flexGrow: p.f.value }}
          data-fact={p.f.id}
          data-tip={`${p.name}: ${formatFact(p.f)}`}
        >
          {p.f.value >= 12 ? formatFact(p.f) : null}
        </span>
      ))}
    </div>
  );
}
