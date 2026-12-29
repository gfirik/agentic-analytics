/** @jsxRuntime automatic */
/** @jsxImportSource react */
// The report's charts (report-schema §5c, §6): server-rendered SVG over facts the report already holds. Every number a
// chart shows is a fact's own value, so the scale is labelled by the highest and lowest points, never by round ticks.
// Each point has a full-height hit area that opens the fact, and a table of the same numbers sits under the chart.
import type { Fact, FactSeries } from "@agentic-analytics/schema";
import { formatFact, formatPeriodLabel, formatShort } from "../format.ts";
import { type Ctx, Num } from "../parts.tsx";
import { linePath, periodIndex, runs, type Spot, scale, yearLength } from "./geometry.ts";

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
      {runs(points).map((r) => (
        <path key={r[0]?.period} className="ln" d={linePath(r, x, y)} />
      ))}
      <circle className="dot" cx={x(last.at)} cy={y(last.value)} r={4} />
    </svg>
  );
}

const [W, H] = [680, 200];
const PLOT = { left: 64, right: W - 16, top: 26, bottom: H - 26 };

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
  const x = scale(first.at, last.at, PLOT.left + 10, PLOT.right - 10);
  const y = scale(min, max, PLOT.bottom - 8, PLOT.top + 4);

  const marked = points.filter((p) => marks?.has(p.fact.id));
  const event = marked.at(-1);
  // Labels: the marked change, then the latest value when it is far enough away not to touch it.
  const labelled = [event, last].filter(
    (p, i, all): p is ChartPoint => p !== undefined && (i === 0 || !all[0] || Math.abs(x(p.at) - x(all[0].at)) > 110),
  );
  const step = points.length > 1 ? (x(last.at) - x(first.at)) / (last.at - first.at) : PLOT.right - PLOT.left;
  const ticks = [first, event, last].filter(
    (p, i, all): p is ChartPoint =>
      p !== undefined && all.every((q, j) => q === undefined || j === i || i !== 1 || Math.abs(x(p.at) - x(q.at)) > 80),
  );
  const anchor = (px: number) => (px < PLOT.left + 60 ? "start" : px > PLOT.right - 60 ? "end" : "middle");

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
        {(max > min ? [high, low] : [high]).map((p) => (
          <g key={p.fact.id}>
            <line className="rule" x1={PLOT.left} x2={PLOT.right} y1={y(p.value)} y2={y(p.value)} />
            {labelled.includes(p) ? null : (
              <text className="ax" x={PLOT.left - 8} y={y(p.value) + 4} textAnchor="end">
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
            textAnchor={anchor(x(p.at))}
          >
            {formatPeriodLabel(p.period)}
          </text>
        ))}
        {runs(lastYear).map((r) => (
          <path key={r[0]?.at} className="ln ago" d={linePath(r, x, (v) => clamp(y(v)))} />
        ))}
        {runs(points).map((r) =>
          r.length > 1 ? (
            <path key={r[0]?.period} className="ln" d={linePath(r, x, y)} />
          ) : (
            r.map((p) => <circle key={p.period} className="dot" cx={x(p.at)} cy={y(p.value)} r={3} />)
          ),
        )}
        <circle className="dot" cx={x(last.at)} cy={y(last.value)} r={4.5} />
        {marked.map((p) => (
          <circle key={p.period} className="dot mk" cx={x(p.at)} cy={y(p.value)} r={5} />
        ))}
        {labelled.map((p) => (
          <text
            key={p.period}
            className={p === low ? "val low" : "val"}
            x={x(p.at)}
            y={labelY(y(p.value), p === low)}
            textAnchor={anchor(x(p.at))}
          >
            {formatShort(p.fact)}
          </text>
        ))}
        {points.map((p) => {
          const ago = earlier.get(p.at);
          const w = Math.max(12, step);
          return (
            <g key={p.period} className="pt" data-fact={p.fact.id} data-tip={tip(p, ago)}>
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

/** Parts of one whole on a line, widths by their share facts. */
export function ShareBar({ parts, ctx }: { parts: readonly { readonly name: string; readonly share: string }[]; ctx: Ctx }) {
  const shown = parts.flatMap((p) => {
    const f = ctx.facts.get(p.share);
    return f && f.value > 0 ? [{ ...p, f }] : [];
  });
  if (!shown.length) return null;
  return (
    <div className="sbar" role="img" aria-label={shown.map((p) => `${p.name}: ${formatFact(p.f)}`).join(", ")}>
      {shown.map((p, i) => (
        <span
          key={p.name}
          className={`s${i}`}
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
