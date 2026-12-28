import type { ReactNode } from 'react';
import { Check, CircleX, Info, TriangleAlert, X } from '../icons';
import { cx } from './cx';

export type Tone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'info';

const TONE_ICON: Partial<Record<Tone, ReactNode>> = {
  success: <Check size={12} aria-hidden="true" />,
  warning: <TriangleAlert size={12} aria-hidden="true" />,
  danger: <CircleX size={12} aria-hidden="true" />,
  info: <Info size={12} aria-hidden="true" />,
};

export interface BadgeProps {
  tone?: Tone;
  /** subtle: tinted (default); solid: filled; outline: bordered. */
  variant?: 'subtle' | 'solid' | 'outline';
  /** Status icon next to the text (default on for success/warning/danger/info). The TEXT always carries the status: never colour alone. */
  icon?: boolean;
  className?: string;
  /** The status in words: "Overdue", "Done", "3 due". Required: a Badge without text is not allowed. */
  children: ReactNode;
}

export const Badge = ({ tone = 'neutral', variant = 'subtle', icon = true, className, children }: BadgeProps) => (
  <span className={cx('ds-badge', `ds-badge-${tone}`, `ds-badge-${variant}`, className)}>
    {icon && TONE_ICON[tone] && <span className="ds-badge-icon">{TONE_ICON[tone]}</span>}
    {children}
  </span>
);

export interface TagProps {
  children: string;
  /** When provided a remove button ("Remove <tag>") is rendered. */
  onRemove?: () => void;
  className?: string;
}

/** User-owned label (topic, tag). Neutral, removable. */
export const Tag = ({ children, onRemove, className }: TagProps) => (
  <span className={cx('ds-tag', className)}>
    <span>{children}</span>
    {onRemove && (
      <button type="button" className="ds-tag-remove" aria-label={`Remove ${children}`} onClick={onRemove}>
        <X size={12} aria-hidden="true" />
      </button>
    )}
  </span>
);
