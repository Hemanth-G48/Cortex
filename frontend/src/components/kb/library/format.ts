import type { Tone } from '../../../design/ui';

/** Document index status -> Badge tone. The badge text always names the status; colour only reinforces it. */
export const STATUS_TONE: Record<string, Tone> = {
  new: 'info',
  changed: 'warning',
  unchanged: 'success',
  deleted: 'neutral',
  failed: 'danger',
  draft: 'primary',
};

/** Background job status -> Badge tone. */
export const JOB_TONE: Record<string, Tone> = {
  queued: 'neutral',
  running: 'info',
  done: 'success',
  failed: 'danger',
  interrupted: 'warning',
};

export const formatDateTime = (iso: string | null | undefined): string =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '—';
