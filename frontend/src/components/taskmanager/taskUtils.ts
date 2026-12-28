import type { Task } from '../../services/api';
import type { Tone } from '../../design/ui';
import { localIso } from '../../utils/localDate';

/** One place for the task vocabulary used by the Tasks list, the Board and the project checklist. */
export const STATUSES = ['Not started', 'In progress', 'Completed'] as const;
export const PRIORITIES = ['High', 'Medium', 'Low'] as const;

export const isDone = (t: Pick<Task, 'status'>): boolean => t.status === 'Completed';

const PRIORITY_TONE: Record<string, Tone> = { high: 'danger', medium: 'warning', low: 'neutral' };
/** Badge tone for a priority tag. The badge text always names the priority, so colour is never the only signal. */
export const priorityTone = (p: string | null | undefined): Tone => PRIORITY_TONE[(p ?? '').toLowerCase()] ?? 'neutral';

export const statusTone = (status: string): Tone => (status === 'Completed' ? 'success' : status === 'In progress' ? 'warning' : 'neutral');

const addDays = (iso: string, days: number): string => {
  const [y, m, d] = iso.split('-').map(Number);
  return localIso(new Date(y, m - 1, d + days));
};

export type DueFilter = 'any' | 'overdue' | 'today' | 'week' | 'none';

/** Whether a task's due date matches the filter. Completed tasks are never overdue. */
export function matchesDue(task: Task, filter: DueFilter, today: string = localIso()): boolean {
  if (filter === 'any') return true;
  if (filter === 'none') return !task.due_date;
  if (!task.due_date) return false;
  if (filter === 'overdue') return task.due_date < today && !isDone(task);
  if (filter === 'today') return task.due_date === today;
  return task.due_date >= today && task.due_date <= addDays(today, 6);
}

export type DueState = 'overdue' | 'today' | 'soon' | 'later' | 'none';

export function dueState(task: Pick<Task, 'due_date' | 'status'>, today: string = localIso()): DueState {
  if (!task.due_date) return 'none';
  if (task.due_date === today) return 'today';
  if (task.due_date < today) return isDone(task) ? 'later' : 'overdue';
  return task.due_date <= addDays(today, 2) ? 'soon' : 'later';
}

export type TaskSort = 'due' | 'priority' | 'title';
const RANK: Record<string, number> = { high: 0, medium: 1, low: 2 };

/** Stable sort: due date (no date last), priority (high first) or title. */
export function sortTasks(tasks: Task[], sort: TaskSort): Task[] {
  const byDue = (a: Task, b: Task) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999');
  const byPriority = (a: Task, b: Task) => (RANK[(a.priority_tag ?? '').toLowerCase()] ?? 3) - (RANK[(b.priority_tag ?? '').toLowerCase()] ?? 3);
  const cmp = sort === 'title' ? (a: Task, b: Task) => a.title.localeCompare(b.title)
    : sort === 'priority' ? (a: Task, b: Task) => byPriority(a, b) || byDue(a, b)
    : (a: Task, b: Task) => byDue(a, b) || byPriority(a, b);
  return [...tasks].sort(cmp);
}

/** Badge for a project's `deadline_status` ("Overdue", "7 Days to go", "Completed", "No deadline"). null = show nothing. */
export function deadlineBadge(status: string | undefined): { tone: Tone; text: string } | null {
  if (!status || status === 'No deadline') return null;
  if (status === 'Completed') return { tone: 'success', text: status };
  if (status === 'Overdue') return { tone: 'danger', text: status };
  const m = /^(\d+) days? to go/i.exec(status);
  return m ? { tone: Number(m[1]) <= 7 ? 'warning' : 'info', text: status } : null;
}
