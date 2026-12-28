import { Link } from 'react-router-dom';
import { ChartContainer, EmptyState, Table, type Column } from '../../design/ui';
import { StudentRadarChart } from '../visualization/RadarChart';
import './life.css';

export interface LifeDimension {
  label: string;
  value: number;
}

const columns: Column<LifeDimension>[] = [
  { id: 'label', header: 'Dimension', cell: (d) => d.label },
  { id: 'value', header: 'Score (0-100)', numeric: true, cell: (d) => Math.round(d.value) },
];

/**
 * Life dimensions radar. Defect #39: the axes are whatever the live sources return (the parent maps life-area
 * progress and this week's vault mastery into `dimensions`); an empty result shows the empty state, never made-up numbers.
 */
export const RadarChartWidget = ({ dimensions }: { dimensions?: LifeDimension[] }) => {
  const list = dimensions ?? [];
  if (list.length === 0) {
    return (
      <section className="lf-panel" aria-label="Life dimensions">
        <EmptyState
          title="No life dimensions yet"
          description="Create life areas or study in the vault to populate this chart."
          action={<Link className="ds-btn ds-btn-secondary ds-btn-md" to="/life-planner?tab=areas">Add a life area</Link>}
        />
      </section>
    );
  }
  const strongest = [...list].sort((a, b) => b.value - a.value)[0];
  const weakest = [...list].sort((a, b) => a.value - b.value)[0];
  return (
    <section className="lf-panel" aria-label="Life dimensions">
      <ChartContainer
        title="Life dimensions"
        summary={`${list.length} dimensions. Strongest: ${strongest.label} (${Math.round(strongest.value)}). Weakest: ${weakest.label} (${Math.round(weakest.value)}).`}
        height={280}
        dataTable={<Table caption="Life dimension scores" columns={columns} rows={list} rowKey={(d) => d.label} />}
      >
        <StudentRadarChart data={list.map((d) => ({ subject: d.label, score: d.value, fullMark: 100 }))} />
      </ChartContainer>
    </section>
  );
};
