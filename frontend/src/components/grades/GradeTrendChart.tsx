import { useEffect, useRef, useState } from 'react';
import type { Grade } from '../../services/api';
import '../courses/courses.css';

/** Percentage of one grade, or null when it has no points possible. */
export const gradePercent = (g: Grade): number | null => (g.points_possible > 0 ? (g.points_earned / g.points_possible) * 100 : null);

export const PASS_PCT = 60;
const PAD = { l: 40, r: 56, t: 16, b: 12 };
const LABEL_LIMIT = 14;

interface Props {
  grades: Grade[];
  height?: number;
}

/**
 * SVG trend of grade percentages in the order given, with the 60 % pass line. Pure and presentational:
 * the colours come from CSS classes (theme tokens), so light and dark both work. A point below the
 * pass mark is a hollow ring as well as a different colour, and every value is labelled.
 */
export const GradeTrendChart = ({ grades, height = 180 }: Props) => {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pts = grades.map((g) => ({ g, pct: gradePercent(g) })).filter((p): p is { g: Grade; pct: number } => p.pct !== null);
  const top = Math.max(100, Math.ceil(Math.max(0, ...pts.map((p) => p.pct)) / 10) * 10);
  const iw = width - PAD.l - PAD.r;
  const ih = height - PAD.t - PAD.b;
  const x = (i: number) => PAD.l + (pts.length === 1 ? iw / 2 : (i * iw) / Math.max(1, pts.length - 1));
  const y = (v: number) => PAD.t + ih - (v / top) * ih;
  const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i)},${y(p.pct)}`).join(' ');
  const area = pts.length > 1 ? `${line} L${x(pts.length - 1)},${y(0)} L${x(0)},${y(0)} Z` : '';

  return (
    <div ref={ref} className="crs-chart">
      {pts.length === 0 ? (
        <p className="crs-chart-empty" style={{ height }}>No graded items yet</p>
      ) : (
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false">
          {[0, 50, 100].map((v) => (
            <g key={v}>
              <line className="crs-chart-grid" x1={PAD.l} x2={width - PAD.r} y1={y(v)} y2={y(v)} />
              <text className="crs-chart-tick" x={PAD.l - 8} y={y(v)} textAnchor="end" dominantBaseline="middle">{v}%</text>
            </g>
          ))}
          <line className="crs-chart-pass" x1={PAD.l} x2={width - PAD.r} y1={y(PASS_PCT)} y2={y(PASS_PCT)} />
          <text className="crs-chart-tick" x={width - PAD.r + 6} y={y(PASS_PCT)} dominantBaseline="middle">Pass {PASS_PCT}%</text>
          {area && <path className="crs-chart-area" d={area} />}
          <path className="crs-chart-line" d={line} />
          {pts.map((p, i) => {
            const pass = p.pct >= PASS_PCT;
            const labelled = pts.length <= LABEL_LIMIT || i === pts.length - 1;
            return (
              <g key={p.g.id}>
                <circle className={pass ? 'crs-chart-dot' : 'crs-chart-dot is-below'} cx={x(i)} cy={y(p.pct)} r={4.5}>
                  <title>{`${p.g.title}: ${Math.round(p.pct)}%`}</title>
                </circle>
                {labelled && <text className="crs-chart-label" x={x(i)} y={y(p.pct) - 10} textAnchor="middle">{Math.round(p.pct)}%</text>}
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
};
