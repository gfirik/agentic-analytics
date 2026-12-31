/** @jsxRuntime automatic */
/** @jsxImportSource react */
// The chart that opens the report (report-schema §5c, §6): the lead metric over the whole period, across the page. Drawn
// twice, wide and narrow, because an SVG's text shrinks with it; the stylesheet shows the one that fits. Every number is
// a fact, and every point opens it.
import { formatFact, formatPeriodLabel, formatShort, shortPeriod } from "../format.ts";
import type { ChartPoint } from "./charts.tsx";
import { curvePath, runs, scale, textWidth } from "./geometry.ts";

interface Shape {
  readonly name: "wide" | "narrow";
  readonly W: number;
  readonly H: number;
  readonly left: number;
  /** Room for the latest value beside its point; the narrow chart puts it above instead. */
  readonly right: number;
  readonly text: number;
  readonly big: number;
  /** Period names at most, along the bottom. */
  readonly names: number;
}

const WIDE: Shape = { name: "wide", W: 1500, H: 360, left: 44, right: 150, text: 16, big: 27, names: 13 };
const NARROW: Shape = { name: "narrow", W: 390, H: 270, left: 24, right: 30, text: 13, big: 20, names: 5 };
const TOP = 62;

function Drawing({ points, label, base, s }: { points: readonly ChartPoint[]; label: string; base?: string | undefined; s: Shape }) {
  const first = points[0] as ChartPoint;
  const last = points.at(-1) as ChartPoint;
  const values = points.map((p) => p.value);
  const [min, max] = [Math.min(...values), Math.max(...values)];
  const bottom = s.H - 48;
  const x = scale(first.at, last.at, s.left, s.W - s.right);
  // From zero, so a fall looks as large as it is.
  const y = scale(Math.min(0, min), Math.max(0, max), bottom, TOP);
  const beside = s.name === "wide";
  const every = Math.ceil(points.length / s.names);
  const lastName = points.length - 1;
  // On the narrow chart a line that falls to the latest point leaves no room above it; under it there is, unless that is the axis.
  const before = points.at(-2);
  const under = !beside && before !== undefined && before.value > last.value && y(last.value) + 14 + s.big < bottom;
  const lines = runs(points).filter((r) => r.length > 1);

  // Values written on the chart: the latest always, then the one it is compared with, the highest and the lowest, each
  // only where it touches none already there.
  const taken = beside ? [] : [span(last, formatShort(last.fact), s.big)];
  function span(p: ChartPoint, text: string, size: number) {
    const half = textWidth(text, size) / 2 + 6;
    return { p, from: x(p.at) - half, to: x(p.at) + half };
  }
  for (const p of [points.find((q) => q.period === base), points.find((q) => q.value === max), points.find((q) => q.value === min)]) {
    if (!p || p === last || taken.some((t) => t.p === p)) continue;
    const it = span(p, formatShort(p.fact), s.text);
    if (it.from >= 0 && it.to <= s.W && taken.every((t) => it.to < t.from || it.from > t.to)) taken.push(it);
  }
  const reach = lastName > 0 ? (x(last.at) - x(first.at)) / (last.at - first.at) : s.W;

  return (
    <svg
      className={`field ${s.name}`}
      viewBox={`0 0 ${s.W} ${s.H}`}
      role="img"
      aria-label={`${label}, ${formatPeriodLabel(first.period)} to ${formatPeriodLabel(last.period)}`}
    >
      <defs>
        <linearGradient id={`g-${s.name}`} x1="0" x2="1">
          <stop className="g0" />
          <stop className="g1" offset="1" />
        </linearGradient>
        <filter id={`b-${s.name}`} x="-10%" y="-80%" width="120%" height="260%">
          <feGaussianBlur stdDeviation={beside ? 16 : 9} />
        </filter>
      </defs>
      {points.map((p, i) =>
        (lastName - i) % every === 0 ? (
          <g key={p.period}>
            <line className="post" x1={x(p.at)} x2={x(p.at)} y1={TOP - 26} y2={bottom} />
            <text className="name" x={x(p.at)} y={s.H - 16} fontSize={s.text} textAnchor="middle">
              {shortPeriod(p.period, i < every || p === first)}
            </text>
          </g>
        ) : null,
      )}
      {lines.map((r) => (
        <path
          key={`glow-${r[0]?.at}`}
          className="glow"
          d={curvePath(r, x, y)}
          stroke={`url(#g-${s.name})`}
          strokeWidth={beside ? 58 : 32}
          filter={`url(#b-${s.name})`}
        />
      ))}
      {lines.map((r) => (
        <path key={r[0]?.at} className="river" d={curvePath(r, x, y)} pathLength={1} />
      ))}
      {points.map((p) => (
        <circle
          key={p.period}
          className={p === last ? "stone now" : "stone"}
          cx={x(p.at)}
          cy={y(p.value)}
          r={p === last ? (beside ? 10 : 8) : beside && every === 1 ? 6 : 3.5}
        />
      ))}
      {taken
        .filter((t) => t.p !== last)
        .map(({ p }) => (
          <text key={p.period} className="at" x={x(p.at)} y={y(p.value) - (beside ? 26 : 18)} fontSize={s.text} textAnchor="middle">
            {formatShort(p.fact)}
          </text>
        ))}
      <text
        className="latest"
        x={beside ? x(last.at) + 22 : Math.min(x(last.at), s.W - textWidth(formatShort(last.fact), s.big) / 2 - 4)}
        y={beside ? y(last.value) + 9 : under ? y(last.value) + 12 + s.big : y(last.value) - 20}
        fontSize={s.big}
        textAnchor={beside ? "start" : "middle"}
      >
        {formatShort(last.fact)}
      </text>
      {points.map((p) => {
        const w = Math.max(12, reach);
        return (
          <g
            key={p.period}
            className="pt"
            tabIndex={-1}
            data-fact={p.fact.id}
            data-tip={`${formatPeriodLabel(p.period)}: ${formatFact(p.fact)}`}
          >
            <circle className="halo" cx={x(p.at)} cy={y(p.value)} r={beside ? 15 : 12} />
            <rect x={x(p.at) - w / 2} y={TOP - 40} width={w} height={bottom - TOP + 60} />
          </g>
        );
      })}
    </svg>
  );
}

/** `base` is the period the latest one is compared with. */
export function HeroChart({ points, label, base }: { points: readonly ChartPoint[]; label: string; base?: string | undefined }) {
  return points.length < 2 ? null : (
    <>
      <Drawing points={points} label={label} base={base} s={WIDE} />
      <Drawing points={points} label={label} base={base} s={NARROW} />
    </>
  );
}
