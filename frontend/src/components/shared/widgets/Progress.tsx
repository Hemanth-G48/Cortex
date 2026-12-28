import type { CSSProperties } from 'react';

interface Props {
  /** 0..max */
  value: number;
  max?: number;
  label: string;
  /** Show the label text beside the bar (otherwise it is only the accessible name). */
  showLabel?: boolean;
  tone?: 'primary' | 'success' | 'info' | 'warning' | 'danger';
  /** Value text; defaults to the rounded percentage. */
  valueText?: string;
}

/** Progress bar with the number in words beside it. Width is the only inline value (a data custom property). */
export const QcProgress = ({ value, max = 100, label, showLabel = true, tone = 'primary', valueText }: Props) => {
  const pct = Math.max(0, Math.min(100, max > 0 ? (value / max) * 100 : 0));
  return (
    <div className={`qc-progress${tone === 'primary' ? '' : ` is-${tone}`}`}>
      {showLabel && <span className="qc-progress-label">{label}</span>}
      <div className="qc-progress-track" role="progressbar" aria-label={`${label} progress`} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
        <span className="qc-progress-fill" style={{ '--qc-pct': `${pct}%` } as CSSProperties} />
      </div>
      <span className="qc-progress-value">{valueText ?? `${Math.round(pct)}%`}</span>
    </div>
  );
};
