import { useId, type ReactNode } from 'react';
import { cx } from './cx';

export interface ChartContainerProps {
  title: string;
  /** One-sentence takeaway for screen readers and sighted readers ("Study time rose 12% this week"). Required. */
  summary: string;
  /** Optional accessible alternative: a real <Table> of the same data, revealed under "View data". */
  dataTable?: ReactNode;
  actions?: ReactNode;
  /** Height of the plot area in px (recharts needs a sized parent). */
  height?: number;
  /** The chart. Colour with CHART_COLORS / chartAxisProps from design/ui/chart. */
  children: ReactNode;
  className?: string;
}

/** Titled, described chart frame. The chart itself is presentational; the summary and optional table are the accessible content. */
export const ChartContainer = ({ title, summary, dataTable, actions, height = 240, children, className }: ChartContainerProps) => {
  const id = useId();
  return (
    <figure className={cx('ds-chart', className)} aria-labelledby={`${id}-t`} aria-describedby={`${id}-s`}>
      <div className="ds-chart-head">
        <figcaption id={`${id}-t`} className="ds-title-card">
          {title}
        </figcaption>
        {actions}
      </div>
      <p id={`${id}-s`} className="ds-chart-summary">
        {summary}
      </p>
      <div className="ds-chart-plot" style={{ height }} role="img" aria-label={`${title}. ${summary}`}>
        {children}
      </div>
      {dataTable && (
        <details className="ds-chart-data">
          <summary>View data as table</summary>
          {dataTable}
        </details>
      )}
    </figure>
  );
};
