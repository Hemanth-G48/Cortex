import type { ReactNode } from 'react';
import { CircleAlert, CircleCheck, Info, TriangleAlert } from '../../design/icons';
import { cx } from '../../design/ui';

export interface NoticeProps {
  tone: 'info' | 'success' | 'warning' | 'danger';
  /** `alert` for a failure the user must see now; `status` for a polite result; none for static copy. */
  role?: 'alert' | 'status';
  action?: ReactNode;
  className?: string;
  'data-testid'?: string;
  children: ReactNode;
}

const ICON = { info: Info, success: CircleCheck, warning: TriangleAlert, danger: CircleAlert } as const;

/** An inline message with an icon and words, so the tone is never carried by colour alone. */
export const Notice = ({ tone, role, action, className, children, ...rest }: NoticeProps) => {
  const Icon = ICON[tone];
  return (
    <div className={cx('ig-notice', `ig-notice-${tone}`, className)} role={role} {...rest}>
      <Icon size={16} aria-hidden="true" className="ig-notice-icon" />
      <div className="ig-notice-body">{children}</div>
      {action && <div className="ig-notice-action">{action}</div>}
    </div>
  );
};
