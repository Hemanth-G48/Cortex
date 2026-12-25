import type { CSSProperties, ReactNode } from 'react';

export type NoticeKind = 'success' | 'error' | 'info';

/**
 * Inline result message. Maps the result kind to the existing `notice-*`
 * classes (settings.css / theme.css), so a failure never uses success styling.
 */
export const Notice = ({ kind, children, style }: { kind: NoticeKind; children: ReactNode; style?: CSSProperties }) => (
  <div className={`notice notice-${kind}`} style={style}>
    {children}
  </div>
);
