import type { Tone } from '../../design/ui';
import type { BookCategory, BookGapStatus } from '../../services/api';

export const CATEGORY_LABEL: Record<BookCategory, string> = { reading: 'Reading', finished: 'Finished', want: 'Want to read' };

/** Words first, colour second: every status carries its sentence. */
export const STATUS_META: Record<BookGapStatus, { label: string; tone: Tone }> = {
  KNOWN: { label: 'Already know', tone: 'success' },
  PARTIALLY_KNOWN: { label: 'Partially known', tone: 'warning' },
  UNKNOWN: { label: 'Not in your Second Brain', tone: 'danger' },
  NEEDS_REVIEW: { label: 'Needs review', tone: 'info' },
};

export const LEVEL_LABEL: Record<number, string> = { 1: 'Chapter', 2: 'Section', 3: 'Subsection' };

export const pageRange = (start: number | null, end: number | null): string | null => {
  if (start == null) return null;
  return end == null || end === start ? `p. ${start}` : `pp. ${start}–${end}`;
};
