import type { Tone } from '../../design/ui';
import { daysUntil, formatDay } from '../academics/dueDate';
import type { StudyPlan, StudyPlanWeek } from '../../services/api';

export interface Draft {
  subject: string;
  examDate: string;
  weeks: StudyPlanWeek[];
}

export const toDraft = (p: StudyPlan): Draft => ({ subject: p.subject, examDate: p.exam_date ?? '', weeks: p.weeks.map((w) => ({ ...w })) });

/** Same fields, same order: an unchanged draft is not "unsaved". */
export const isDirty = (draft: Draft, plan: StudyPlan): boolean => JSON.stringify(draft) !== JSON.stringify(toDraft(plan));

/** The PUT body: tasks are edited one per line; blank lines are dropped on save. Week numbers follow their order. */
export const draftWeeks = (d: Draft): StudyPlanWeek[] =>
  d.weeks.map((w, i) => ({ ...w, week: i + 1, tasks: w.tasks.map((t) => t.trim()).filter((t) => t.length > 0) }));

/** The exam date in words (never colour alone): "Exam Mon, Jan 5 · in 12 days". */
export const examCountdown = (date: string | null): { text: string; tone: Tone } | null => {
  if (!date) return null;
  const n = daysUntil(date);
  const when = formatDay(date);
  if (n < 0) return { text: `Exam ${when} · passed`, tone: 'neutral' };
  if (n === 0) return { text: `Exam ${when} · today`, tone: 'danger' };
  if (n === 1) return { text: `Exam ${when} · tomorrow`, tone: 'warning' };
  return { text: `Exam ${when} · in ${n} days`, tone: n <= 7 ? 'warning' : 'neutral' };
};

export const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
