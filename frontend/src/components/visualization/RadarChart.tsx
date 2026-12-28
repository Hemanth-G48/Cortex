import {
  RadarChart as RechartRadar,
  PolarGrid,
  PolarAngleAxis,
  PolarRadiusAxis,
  Radar,
  ResponsiveContainer,
  Tooltip,
} from 'recharts';
import { CHART_COLORS } from '../../design/ui';

export interface RadarDataPoint {
  subject: string;
  score: number;
  fullMark: number;
}

interface StudentRadarChartProps {
  data: RadarDataPoint[];
  /** A theme-aware colour from `CHART_COLORS`; defaults to the first series colour. */
  color?: string;
}

/** Radar chart for life dimensions. Data is always supplied by the caller: there is no built-in sample series. */
export const StudentRadarChart = ({ data, color = CHART_COLORS[0] }: StudentRadarChartProps) => (
  <ResponsiveContainer width="100%" height="100%">
    <RechartRadar data={data} cx="50%" cy="50%" outerRadius="70%">
      <PolarGrid stroke="var(--ds-chart-grid)" />
      <PolarAngleAxis dataKey="subject" tick={{ fill: 'var(--ds-text-secondary)', fontSize: 12 }} />
      <PolarRadiusAxis angle={30} domain={[0, 100]} tick={false} axisLine={false} />
      <Tooltip
        contentStyle={{
          background: 'var(--ds-surface-raised)',
          border: '1px solid var(--ds-border)',
          borderRadius: 'var(--ds-radius-md)',
          color: 'var(--ds-text)',
          fontSize: 'var(--ds-text-sm)',
        }}
      />
      <Radar name="Score" dataKey="score" stroke={color} fill={color} fillOpacity={0.2} strokeWidth={2} />
    </RechartRadar>
  </ResponsiveContainer>
);
