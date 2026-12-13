// Deadline reminders — Cortex step 4C.
//
// The calendar runtime (CalendarRuntime, below) checks every 30 seconds
// and fires an in-app message plus a browser notification once per
// reminder. This module is the pure engine it drives: which due work
// is owed a reminder at 09:00 on its due date, and which reminders have
// already fired. "Fired" is persisted in localStorage so reloading the
// page never re-fires a reminder. Completed items never fire.
// Reminders only fire while a Cortex tab is open — the runtime lives in
// the tab, so with no tab open nothing fires (stated in the UI).

export type DueWorkKind = 'task' | 'assignment' | 'exam';

export interface DueWorkItem {
  kind: DueWorkKind;
  id: number;
  title: string;
  /** Local YYYY-MM-DD due date. */
  dueDate: string;
  done: boolean;
}

export const REMINDER_STORAGE_KEY = 'cortex.deadlineReminders.fired';
export const REMINDER_HOUR = 9;

export function reminderKey(item: DueWorkItem): string {
  return `${item.kind}:${item.id}:${item.dueDate}`;
}

function readFired(): string[] {
  try {
    const raw = localStorage.getItem(REMINDER_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(v => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

/** Keys of reminders that have already fired (survives reloads). */
export function firedKeys(): string[] {
  return readFired();
}

export function markFired(key: string): void {
  try {
    const keys = readFired();
    if (keys.includes(key)) return;
    keys.push(key);
    localStorage.setItem(REMINDER_STORAGE_KEY, JSON.stringify(keys));
  } catch {
    /* storage unavailable (private mode): fall back to no persistence */
  }
}

function isDueToday(item: DueWorkItem, now: Date): boolean {
  const pad = (n: number) => String(n).padStart(2, '0');
  const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return item.dueDate === today;
}

/** Items owed a reminder right now: due today, not done, not yet fired, at/after 09:00. */
export function dueReminders(
  items: DueWorkItem[],
  now: Date,
  fired: string[] = firedKeys(),
): DueWorkItem[] {
  if (now.getHours() < REMINDER_HOUR) return [];
  const firedSet = new Set(fired);
  return items.filter(
    item => !item.done && isDueToday(item, now) && !firedSet.has(reminderKey(item)),
  );
}

/**
 * Fire every owed reminder exactly once: marks each as fired (persisted)
 * and returns the items that fired. Later checks (including after a
 * reload) return nothing for the same items.
 */
export function checkReminders(items: DueWorkItem[], now: Date): DueWorkItem[] {
  const due = dueReminders(items, now);
  for (const item of due) markFired(reminderKey(item));
  return due;
}
