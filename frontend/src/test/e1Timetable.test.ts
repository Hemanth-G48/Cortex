import { describe, it, expect } from 'vitest';
import { dayName, layoutDay, overlapIds, toMinutes } from '../components/timetable/timetable';
import type { ScheduleEvent } from '../services/api';

const ev = (id: number, day: number, start: string | null, end: string | null): ScheduleEvent => ({ id, title: `E${id}`, day_of_week: day, start_time: start, end_time: end, event_type: 'class' } as ScheduleEvent);

describe('timetable helpers', () => {
  it('numbers days like the server: 0 is Monday, 6 is Sunday', () => {
    expect(dayName(0)).toBe('Monday');
    expect(dayName(6)).toBe('Sunday');
    expect(dayName(9)).toBe('Day 9');
  });

  it('reads HH:MM and HH:MM:SS, and rejects missing or malformed times', () => {
    expect(toMinutes('09:30')).toBe(570);
    expect(toMinutes('09:30:00')).toBe(570);
    expect(toMinutes(null)).toBeNull();
    expect(toMinutes('soon')).toBeNull();
  });

  it('puts overlapping events in side-by-side lanes and leaves the rest full width', () => {
    const placed = layoutDay([ev(1, 0, '09:00', '11:00'), ev(2, 0, '10:00', '12:00'), ev(3, 0, '13:00', '14:00')]);
    const by = Object.fromEntries(placed.map((p) => [p.event.id, p]));
    expect([by[1].lane, by[1].lanes]).toEqual([0, 2]);
    expect([by[2].lane, by[2].lanes]).toEqual([1, 2]);
    expect([by[3].lane, by[3].lanes]).toEqual([0, 1]);
  });

  it('gives an event without an end a one-hour block, and does not place one without a start', () => {
    const [p] = layoutDay([ev(1, 0, '09:00', null), ev(2, 0, null, null)]);
    expect(p.end - p.start).toBe(60);
    expect(layoutDay([ev(2, 0, null, null)])).toEqual([]);
  });

  it('flags overlaps only within the same day', () => {
    const ids = overlapIds([ev(1, 0, '09:00', '10:30'), ev(2, 0, '10:00', '11:00'), ev(3, 1, '09:00', '10:30'), ev(4, 0, '10:30', '11:30')]);
    expect([...ids].sort()).toEqual([1, 2, 4].sort());
    expect(ids.has(3)).toBe(false);
  });
});
