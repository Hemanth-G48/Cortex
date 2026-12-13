// CalendarRuntime — Cortex step 4C (deadline reminders).
//
// Checks every 30 seconds while a Cortex tab is open and, for each due
// item the engine says is owed a reminder (09:00 on its due date, not
// completed, not fired before), shows an in-app message and a browser
// notification — once per reminder. "Fired" persists in localStorage,
// so reloading never re-fires. With no tab open nothing fires: this
// component IS the open tab (the UI states that limit).
//
// Due work comes from the existing Cortex endpoints: open tasks
// (GET /tasks), incomplete assignments and exams (GET
// /assignments, GET /exams). Failures are silent — a backend
// hiccup must not spam the owner; the next 30s tick retries.

'use client';

import { useEffect, useRef, useState } from 'react';
import { endpoints } from '../../../services/api';
import { checkReminders, type DueWorkItem } from './engine';

const CHECK_INTERVAL_MS = 30_000;

interface Toast {
  key: string;
  title: string;
  detail: string;
}

function browserNotify(title: string, body: string): void {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    new Notification(title, { body });
  } catch {
    /* notifications unavailable */
  }
}

async function loadDueWork(): Promise<DueWorkItem[]> {
  const items: DueWorkItem[] = [];
  const [tasks, assignments, exams] = await Promise.all([
    endpoints.tasks.list().catch(() => []),
    endpoints.assignments.list().catch(() => []),
    endpoints.exams.list().catch(() => []),
  ]);
  for (const t of tasks ?? []) {
    if (t.due_date) {
      items.push({
        kind: 'task',
        id: t.id,
        title: t.title,
        dueDate: t.due_date,
        done: t.status === 'Completed',
      });
    }
  }
  for (const a of assignments ?? []) {
    const due = (a as { due_date?: string | null }).due_date;
    if (due) {
      items.push({
        kind: 'assignment',
        id: a.id,
        title: a.title,
        dueDate: due,
        done: (a as { status?: string }).status === 'Completed',
      });
    }
  }
  for (const e of exams ?? []) {
    if (e.date) {
      items.push({
        kind: 'exam',
        id: e.id,
        title: e.title,
        dueDate: e.date,
        done: (e as { status?: string }).status === 'Completed',
      });
    }
  }
  return items;
}

/** Mounted once in the app shell; polls due work on the 30s cadence. */
export function CalendarRuntime() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      try {
        const work = await loadDueWork();
        if (cancelled) return;
        const fired = checkReminders(work, new Date());
        if (!fired.length) return;
        const now = Date.now();
        setToasts(prev => [
          ...prev,
          ...fired.map((item, i) => ({
            key: `${item.kind}:${item.id}:${item.dueDate}:${now}:${i}`,
            title: 'Deadline today',
            detail: `${item.title} is due today (${item.kind}).`,
          })),
        ]);
        for (const item of fired) {
          browserNotify('Deadline today', `${item.title} is due today.`);
        }
      } catch {
        /* silent: retry on the next tick */
      }
    };
    void tick();
    timerRef.current = window.setInterval(() => void tick(), CHECK_INTERVAL_MS);
    return () => {
      cancelled = true;
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
    };
  }, []);

  if (!toasts.length) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: 'fixed',
        right: 16,
        bottom: 16,
        zIndex: 9999,
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        maxWidth: 340,
      }}
    >
      {toasts.map(toast => (
        <div
          key={toast.key}
          className="card"
          style={{ padding: '0.7rem 0.9rem', display: 'flex', gap: '0.6rem', alignItems: 'flex-start' }}
        >
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 700, fontSize: '0.8rem' }}>{toast.title}</div>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{toast.detail}</div>
          </div>
          <button
            type="button"
            aria-label="Dismiss reminder"
            onClick={() => setToasts(prev => prev.filter(t => t.key !== toast.key))}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)' }}
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
