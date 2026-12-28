import type { Tone } from '../../design/ui';
import type { KbJobStatus } from '../../services/api';

/** Short local date and time ("12/28/26, 6:20 AM"); a dash when the server sent none. */
export const formatDateTime = (iso: string | null | undefined): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
};

/** Status word and tone for a run. The word always carries the status; the tone only reinforces it. */
export const JOB_STATUS: Record<KbJobStatus, { label: string; tone: Tone }> = {
  queued: { label: 'Queued', tone: 'neutral' },
  running: { label: 'Running', tone: 'info' },
  done: { label: 'Done', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  interrupted: { label: 'Interrupted', tone: 'warning' },
};

export const jobStatus = (s: string): { label: string; tone: Tone } =>
  JOB_STATUS[s as KbJobStatus] ?? { label: s.charAt(0).toUpperCase() + s.slice(1), tone: 'neutral' };

/** "3 of 10 items" / "No items"; totals the server has not counted yet stay honest. */
export const itemsText = (processed: number, total: number): string =>
  total > 0 ? `${processed} of ${total} item${total === 1 ? '' : 's'}` : processed > 0 ? `${processed} item${processed === 1 ? '' : 's'}` : 'No items';

/** `{added: 2, changed: 0}` -> "added 2, changed 0"; null when the job reported nothing. */
export const summaryText = (summary: Record<string, number> | null | undefined): string | null => {
  const parts = Object.entries(summary ?? {}).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v}`);
  return parts.length ? parts.join(', ') : null;
};
