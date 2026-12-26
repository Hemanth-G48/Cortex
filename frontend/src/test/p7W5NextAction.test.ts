import { describe, it, expect } from 'vitest';
import { pickNextAction } from '../components/dashboard/dashUtils';
import type { KbRecommendItem, Task, TodayScheduleItem } from '../services/api';

const TODAY = '2026-12-25';
const task = (id: number, due: string | null, over: Partial<Task> = {}): Task => ({
  id, title: `T${id}`, subject_tag: null, priority_tag: null, priority_quadrant: null,
  due_date: due, status: 'Pending', user_id: 1, project_id: null, ...over,
});
const study = (ready: boolean): KbRecommendItem => ({
  topic_id: 1, topic_name: 'Joins', subject_id: 1, score: 1, ready, blocked_by: [],
  session_length_mins: 20, reasons: { weakness: 1 },
});
const block = (done: boolean, time: string): TodayScheduleItem => ({
  id: 1, time_range: time, activity: 'Read ch. 3', category: 'study', done, source_type: null, source_id: null,
});
const pick = (over: Partial<Parameters<typeof pickNextAction>[0]>) =>
  pickNextAction({ tasks: [], studyItems: [], schedule: [], todayIso: TODAY, nowHM: '10:00', ...over });

describe('pickNextAction', () => {
  it('prefers the highest-priority overdue task', () => {
    const r = pick({
      tasks: [task(1, '2026-12-20', { priority_tag: 'Low' }), task(2, '2026-12-24', { priority_tag: 'High' })],
      studyItems: [study(true)],
    });
    expect(r).toMatchObject({ kind: 'overdue-task', title: 'T2', reason: '1 day overdue' });
  });

  it('skips completed tasks and tasks without a date', () => {
    expect(pick({ tasks: [task(1, '2026-12-20', { status: 'Completed' }), task(2, null)] })).toBeNull();
  });

  it('uses a ready study recommendation, not a blocked one', () => {
    expect(pick({ studyItems: [study(false)] })).toBeNull();
    expect(pick({ studyItems: [study(true)] })).toMatchObject({
      kind: 'study', reason: 'weakest topic', cta: { to: '/practice?topic=1' },
    });
  });

  it('shows the backend reason_text for a ready study recommendation', () => {
    const text = 'Learning at confidence 0.42, below 0.90: practise to confirm it.';
    expect(pick({ studyItems: [{ ...study(true), reason: 'Score 0.42.', reason_text: text }] })).toMatchObject({
      kind: 'study', reason: text,
    });
  });

  it('falls back to a task due today, then the next undone block', () => {
    expect(pick({ tasks: [task(3, TODAY)] })).toMatchObject({ kind: 'due-task', reason: 'due today' });
    expect(pick({ schedule: [block(true, '09:00-10:00'), block(false, '14:00-15:00')] })).toMatchObject({
      kind: 'block', title: 'Read ch. 3', meta: '14:00-15:00',
    });
    expect(pick({ schedule: [block(false, '08:00-09:00')] })).toBeNull();
  });
});
