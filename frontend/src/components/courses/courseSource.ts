import type { Course } from '../../services/api';
import type { Tone } from '../../design/ui';

/** Where a course row comes from. The three sets are mutually exclusive, so a course never shows twice. */
export type CourseSource = 'second-brain' | 'classroom' | 'manual';

export const isSecondBrain = (c: Course) => c.source_type === 'kb_tag' || c.source_type === 'kb_folder' || !!c.kb_tag_id;

export const sourceOf = (c: Course): CourseSource =>
  c.source_type === 'classroom' && !isSecondBrain(c) ? 'classroom' : isSecondBrain(c) ? 'second-brain' : 'manual';

export const SOURCE_LABEL: Record<CourseSource, string> = {
  'second-brain': 'Second Brain',
  classroom: 'Google Classroom',
  manual: 'Manual',
};

export const statusTone = (status: string): Tone => (status === 'Completed' ? 'success' : status === 'In progress' ? 'warning' : 'neutral');

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Local date-time for sync stamps; a missing or invalid value reads as words, never "Invalid Date". */
export const formatTime = (iso?: string | null) => {
  if (!iso) return 'never';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'unknown' : d.toLocaleString();
};

export const formatDate = (iso?: string | null) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString();
};

export const formatDuration = (seconds?: number | null) => {
  if (!seconds) return null;
  const mins = Math.round(seconds / 60);
  if (mins < 1) return '< 1 min';
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rest = mins % 60;
  return rest > 0 ? `${hrs}h ${rest}m` : `${hrs}h`;
};
