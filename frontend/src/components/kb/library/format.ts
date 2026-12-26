import type { CSSProperties } from 'react';

export const STATUS_COLORS: Record<string, string> = {
  new: '#3b82f6',
  changed: '#f59e0b',
  unchanged: '#10b981',
  deleted: '#6b7280',
  failed: '#ef4444',
  draft: '#8b5cf6',
};

export const JOB_COLORS: Record<string, string> = {
  queued: '#6b7280',
  // #3b82f6 was 4.20:1 on its chip tint; #60a5fa clears 4.5:1 (also the progress-bar fill).
  running: '#60a5fa',
  done: '#10b981',
  failed: '#ef4444',
  interrupted: '#f59e0b',
};

export const formatDateTime = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '—';

export const mutedText: CSSProperties = { fontSize: '0.8rem', color: 'var(--text-secondary)' };

export const smallInput: CSSProperties = {
  fontSize: '0.72rem',
  padding: '0.25rem 0.55rem',
  borderRadius: 6,
  border: '1px solid var(--border)',
  background: 'var(--bg-primary)',
  color: 'var(--text-primary)',
};
