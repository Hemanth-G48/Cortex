import type { CSSProperties } from 'react';
import type { ScheduleEvent } from '../../services/api';
import { DAY_NAMES, DAY_SHORT, hhmm, layoutDay, toMinutes } from './timetable';
import '../courses/courses.css';

interface Props {
  entries: ScheduleEvent[];
  /** Open an event (edit). Without it the blocks are plain text. */
  onOpen?: (event: ScheduleEvent) => void;
}

const DEFAULT_FROM = 8;
const DEFAULT_TO = 18;

/**
 * Weekly grid: a column per day (Mon-Fri, plus the weekend when it has events), a row per hour.
 * A block spans its real start and end and sits beside any event it overlaps. The list under the
 * grid is the keyboard and screen-reader equivalent, and it also holds events that have no time.
 */
export const TimetableGrid = ({ entries, onOpen }: Props) => {
  const days = [0, 1, 2, 3, 4, ...[5, 6].filter((d) => entries.some((e) => e.day_of_week === d && toMinutes(e.start_time) !== null))];
  const times = entries.flatMap((e) => [toMinutes(e.start_time), toMinutes(e.end_time)]).filter((m): m is number => m !== null);
  const from = Math.min(DEFAULT_FROM, ...times.map((m) => Math.floor(m / 60)));
  const to = Math.max(DEFAULT_TO, ...times.map((m) => Math.ceil(m / 60)));
  const hours = Array.from({ length: to - from }, (_, i) => from + i);
  const span = (to - from) * 60;

  return (
    <div className="crs-tt" role="group" aria-label="Weekly timetable" style={{ '--crs-tt-days': days.length, '--crs-tt-hours': hours.length } as CSSProperties}>
      <div className="crs-tt-head">
        <div />
        {days.map((d) => <div key={d} className="crs-tt-day"><abbr title={DAY_NAMES[d]}>{DAY_SHORT[d]}</abbr></div>)}
      </div>
      <div className="crs-tt-body">
        <div className="crs-tt-times" aria-hidden="true">
          {hours.map((h) => <div key={h} className="crs-tt-time">{`${h}:00`}</div>)}
        </div>
        {days.map((d) => (
          <div key={d} className="crs-tt-col">
            {layoutDay(entries.filter((e) => e.day_of_week === d)).map((p) => {
              const place = {
                top: `${((p.start - from * 60) / span) * 100}%`,
                height: `${((p.end - p.start) / span) * 100}%`,
                left: `${(p.lane / p.lanes) * 100}%`,
                width: `${100 / p.lanes}%`,
                ...(p.event.color ? { '--crs-accent': p.event.color } : {}),
              } as CSSProperties;
              const label = `${p.event.title}, ${DAY_NAMES[d]} ${hhmm(p.event.start_time)}${p.event.end_time ? `–${hhmm(p.event.end_time)}` : ''}`;
              // Under 45 minutes there is no room for a second line: the time stays in the aria-label, the tooltip and the list below.
              const short = p.end - p.start < 45;
              const inner = (
                <>
                  <span className="crs-tt-name">{p.event.title}</span>
                  <span className="crs-tt-when">{hhmm(p.event.start_time)}{p.event.end_time ? `–${hhmm(p.event.end_time)}` : ''}</span>
                </>
              );
              return onOpen ? (
                <button key={p.event.id} type="button" className={`crs-tt-event${short ? ' is-short' : ''}`} title={label} style={place} aria-label={label} onClick={() => onOpen(p.event)}>{inner}</button>
              ) : (
                <div key={p.event.id} className={`crs-tt-event${short ? ' is-short' : ''}`} title={label} style={place} role="img" aria-label={label}>{inner}</div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
};
