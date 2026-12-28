import type { ScheduleEvent } from '../../services/api';

/** The backend stores `day_of_week` as 0 = Monday ... 6 = Sunday (models/schedule_event.py). */
export const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
export const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export const dayName = (d: number) => DAY_NAMES[d] ?? `Day ${d}`;

/** "09:30:00" or "09:30" -> "09:30"; null stays null. */
export const hhmm = (t: string | null | undefined) => (t ? t.slice(0, 5) : null);

/** Minutes after midnight, or null when the time is missing or malformed. */
export const toMinutes = (t: string | null | undefined): number | null => {
  const m = /^(\d{1,2}):(\d{2})/.exec(t ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

export interface Placed {
  event: ScheduleEvent;
  start: number;
  end: number;
  /** Column among the events that overlap this one, and how many columns the cluster needs. */
  lane: number;
  lanes: number;
}

const DEFAULT_LENGTH = 60;

/** Lay out one day's timed events side by side where they overlap. Events without a start time are not placed. */
export function layoutDay(events: ScheduleEvent[]): Placed[] {
  const timed = events
    .map((event) => {
      const start = toMinutes(event.start_time);
      if (start === null) return null;
      const end = toMinutes(event.end_time);
      return { event, start, end: end !== null && end > start ? end : start + DEFAULT_LENGTH };
    })
    .filter((x): x is { event: ScheduleEvent; start: number; end: number } => x !== null)
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const out: Placed[] = [];
  let cluster: Placed[] = [];
  let laneEnds: number[] = [];
  let clusterEnd = -1;
  const flush = () => {
    for (const p of cluster) p.lanes = laneEnds.length;
    out.push(...cluster);
    cluster = [];
    laneEnds = [];
  };
  for (const t of timed) {
    if (cluster.length > 0 && t.start >= clusterEnd) flush();
    let lane = laneEnds.findIndex((e) => e <= t.start);
    if (lane === -1) { lane = laneEnds.length; laneEnds.push(t.end); } else laneEnds[lane] = t.end;
    cluster.push({ ...t, lane, lanes: 1 });
    clusterEnd = Math.max(clusterEnd, t.end);
  }
  flush();
  return out;
}

/** Ids of timed events that overlap another event on the same day. */
export function overlapIds(events: ScheduleEvent[]): Set<number> {
  const ids = new Set<number>();
  for (let d = 0; d < 7; d += 1) {
    for (const p of layoutDay(events.filter((e) => e.day_of_week === d))) if (p.lanes > 1) ids.add(p.event.id);
  }
  return ids;
}
