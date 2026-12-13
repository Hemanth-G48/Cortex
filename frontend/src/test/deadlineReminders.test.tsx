// Step 4C — deadline reminders (engine contract tests).
//
// The calendar runtime checks every 30s and fires an in-app message +
// browser notification once per reminder. Cortex feeds it due work:
// open tasks, incomplete assignments, exams — each reminding at 09:00
// on its due date, once only, persisted across reloads. Completed
// items never fire. Reminders only fire while a Cortex tab is open
// (stated in the UI; this engine is the in-tab half of that rule).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  reminderKey,
  dueReminders,
  checkReminders,
  firedKeys,
  markFired,
  type DueWorkItem,
} from '../deeptutor/calendar/reminders/engine';

function item(partial: Partial<DueWorkItem>): DueWorkItem {
  return {
    kind: 'task',
    id: 1,
    title: 'Write essay',
    dueDate: '2026-12-14',
    done: false,
    ...partial,
  };
}

describe('deadline reminder engine (step 4C)', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keys reminders by kind, id and due date', () => {
    expect(reminderKey(item({ kind: 'task', id: 7, dueDate: '2026-12-14' }))).toBe(
      'task:7:2026-12-14',
    );
    expect(reminderKey(item({ kind: 'exam', id: 3, dueDate: '2026-12-20' }))).toBe(
      'exam:3:2026-12-20',
    );
  });

  it('an item due today fires once at 09:00 local', () => {
    const now = new Date(2026, 11, 14, 8, 59);
    const due = dueReminders([item({})], now, firedKeys());
    expect(due).toEqual([]); // before 09:00

    const atNine = new Date(2026, 11, 14, 9, 0);
    const fired = checkReminders([item({})], atNine);
    expect(fired).toHaveLength(1);
    expect(fired[0].title).toBe('Write essay');
  });

  it('a completed item never fires', () => {
    const atNine = new Date(2026, 11, 14, 9, 0);
    expect(checkReminders([item({ done: true })], atNine)).toEqual([]);
    expect(
      checkReminders([item({ kind: 'assignment', done: true })], atNine),
    ).toEqual([]);
  });

  it('reloading the page does not fire it again (fired set persists)', () => {
    const atNine = new Date(2026, 11, 14, 9, 0);
    const work = [item({})];
    expect(checkReminders(work, atNine)).toHaveLength(1);
    // "Reload": a fresh check reads the persisted fired set.
    expect(checkReminders(work, atNine)).toEqual([]);
    expect(firedKeys()).toContain('task:1:2026-12-14');
  });

  it('a not-yet-due item does not fire early', () => {
    const atNine = new Date(2026, 11, 14, 9, 0);
    expect(checkReminders([item({ dueDate: '2026-12-15' })], atNine)).toEqual([]);
  });

  it('markFired is idempotent and survives a fresh read', () => {
    const key = 'task:9:2026-12-14';
    markFired(key);
    markFired(key);
    expect(firedKeys()).toEqual([key]);
  });
});
