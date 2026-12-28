import { useState } from 'react';
import { IconButton, SectionHeader } from '../../design/ui';
import { ChevronLeft, ChevronRight } from '../../design/icons';
import { useRequest } from '../../data/useRequest';
import { endpoints } from '../../services/api';
import './life.css';

const DOW = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Compact Monday-first month grid. Days with a daily note in the Second Brain carry a dot AND the words "has a daily note". */
export const MiniCalendar = () => {
  const [cursor, setCursor] = useState(() => new Date());
  const today = new Date();
  // Decorative: a failed lookup just draws no dots (no retry button on a calendar).
  const note = useRequest(['life-planner', 'daily-note-today'], () => endpoints.kb.dailyNotes.today());
  const noteDate = note.data?.date ?? null;

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const startOffset = (new Date(year, month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const total = Math.ceil((startOffset + daysInMonth) / 7) * 7;
  const cells = Array.from({ length: total }, (_, i) => new Date(year, month, i - startOffset + 1));
  const shift = (delta: number) => setCursor((c) => new Date(c.getFullYear(), c.getMonth() + delta, 1));
  const title = cursor.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });

  return (
    <section className="lf-panel lf-cal" aria-label="Calendar">
      <SectionHeader title="Calendar" level={2} />
      <div className="lf-cal-nav">
        <IconButton size="sm" aria-label="Previous month" onClick={() => shift(-1)}><ChevronLeft size={16} /></IconButton>
        <span className="lf-cal-title" aria-live="polite">{title}</span>
        <IconButton size="sm" aria-label="Next month" onClick={() => shift(1)}><ChevronRight size={16} /></IconButton>
      </div>
      <table className="lf-cal-grid">
        <caption className="ds-sr-only">{title}</caption>
        <thead><tr>{DOW.map((d) => <th key={d} scope="col">{d}</th>)}</tr></thead>
        <tbody>
          {Array.from({ length: total / 7 }, (_, w) => (
            <tr key={w}>
              {cells.slice(w * 7, w * 7 + 7).map((d) => {
                const other = d.getMonth() !== month;
                const isToday = sameDay(d, today);
                const hasNote = noteDate !== null && iso(d) === noteDate;
                return (
                  <td
                    key={d.getTime()}
                    className={`lf-cal-day${other ? ' is-other' : ''}${isToday ? ' is-today' : ''}${hasNote ? ' has-note' : ''}`}
                    aria-current={isToday ? 'date' : undefined}
                  >
                    {d.getDate()}
                    {isToday && <span className="ds-sr-only"> (today)</span>}
                    {hasNote && <span className="ds-sr-only"> has a daily note</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
};
