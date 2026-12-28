import type { ReactNode } from 'react';
import { CircleAlert, Info, TriangleAlert } from '../../../design/icons';
import { cx } from '../../../design/ui';

export interface NoticeProps {
  tone: 'info' | 'warning' | 'danger';
  /** `alert` for a failure the learner must see now; `status` for a polite result; none for static copy. */
  role?: 'alert' | 'status';
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}

const ICON = { info: Info, warning: TriangleAlert, danger: CircleAlert } as const;

/** An inline message with an icon and words, so the tone is never carried by colour alone. */
export const Notice = ({ tone, role, action, className, children }: NoticeProps) => {
  const Icon = ICON[tone];
  return (
    <div className={cx('pr-notice', `pr-notice-${tone}`, className)} role={role}>
      <Icon size={16} aria-hidden="true" className="pr-notice-icon" />
      <div className="pr-notice-body">{children}</div>
      {action && <div className="pr-notice-action">{action}</div>}
    </div>
  );
};
