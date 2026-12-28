/** Series colours for recharts / SVG: theme-aware CSS variables (resolve per light/dark). Use in order. */
export const CHART_COLORS = [
  'var(--ds-chart-1)',
  'var(--ds-chart-2)',
  'var(--ds-chart-3)',
  'var(--ds-chart-4)',
  'var(--ds-chart-5)',
  'var(--ds-chart-6)',
] as const;

/** Common recharts axis/grid props so every chart reads the same. */
export const chartAxisProps = {
  stroke: 'var(--ds-border-strong)',
  tick: { fill: 'var(--ds-text-muted)', fontSize: 12 },
  tickLine: false,
} as const;

export const chartGridProps = { stroke: 'var(--ds-chart-grid)', strokeDasharray: '3 3', vertical: false } as const;
