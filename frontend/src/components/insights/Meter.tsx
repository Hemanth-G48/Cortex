import type { CSSProperties } from 'react';
import { cx } from '../../design/ui';

export interface MeterProps {
  /** 0-100. Clamped. */
  value: number;
  /** Accessible name; the value itself should also be written next to the bar (never colour alone). */
  label: string;
  tone?: 'primary' | 'success' | 'warning' | 'danger' | 'info';
  className?: string;
}

/** A thin progress bar. The only inline style is the data-driven width, passed as a custom property. */
export const Meter = ({ value, label, tone = 'primary', className }: MeterProps) => {
  const v = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(v)}
      className={cx('ig-meter', `ig-meter-${tone}`, className)}
    >
      <span style={{ '--ig-w': `${v}%` } as CSSProperties} />
    </div>
  );
};
