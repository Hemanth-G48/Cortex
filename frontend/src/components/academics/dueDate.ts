// Date helpers shared by Assignments and Exams (E3). Dates arrive as `YYYY-MM-DD` and are read in local time.
import type { Tone } from '../../design/ui';

const MS_DAY = 86_400_000;

export const parseDay = (s: string): Date => {
  const [y, m, d] = s.slice(0, 10).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
};

/** Whole days from today to `day` (negative: in the past). */
export const daysUntil = (day: string, now: Date = new Date()): number =>
  Math.round((parseDay(day).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / MS_DAY);

export const formatDay = (day: string): string => {
  const d = parseDay(day);
  if (Number.isNaN(d.getTime())) return '—';
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
};

export interface Urgency {
  /** Words, never colour alone: "Overdue by 3 days", "Due today", "In 5 days". */
  label: string;
  tone: Tone;
}

const plural = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

export const urgency = (day: string, noun: 'Due' | 'In' = 'Due', now: Date = new Date()): Urgency => {
  const n = daysUntil(day, now);
  if (n < 0) return { label: `Overdue by ${plural(-n)}`, tone: 'danger' };
  if (n === 0) return { label: `${noun} today`, tone: 'warning' };
  if (n === 1) return { label: `${noun} tomorrow`, tone: 'warning' };
  if (n <= 7) return { label: `In ${plural(n)}`, tone: 'warning' };
  return { label: `In ${plural(n)}`, tone: 'neutral' };
};
