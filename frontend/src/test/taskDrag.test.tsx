// Step 4B — time blocking by drag (frontend contract tests).
//
// The adapted TimeGrid dropped DeepTutor's HTML5 task-drag drop targets
// ("dropped the task-drag (HTML5) drop targets"). Step 4 restores them
// for Cortex tasks: a task chip dragged onto the time grid creates a
// calendar event with task_id set; dropping the same task twice makes
// two blocks (no silent dedupe).
//
// These tests pin the drop behaviour at the TimeGrid boundary using the
// same data-* conventions the grid already exposes (data-cal-col).
// Transport is mocked at ../transport/api, as in calendarScreen.test.tsx.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import { TimeGrid } from '../deeptutor/calendar/components/TimeGrid';
import type { CalendarItem } from '../deeptutor/calendar/model/items';
import * as api from '../deeptutor/calendar/transport/api';

const TASK_DRAG_TYPE = 'application/x-cortex-task';

function gridProps(overrides: Record<string, unknown> = {}) {
  return {
    days: [new Date(2026, 11, 14), new Date(2026, 11, 15)],
    items: [] as CalendarItem[],
    now: new Date(2026, 11, 14, 9, 0),
    draft: null,
    selectedKey: null,
    onCreate: vi.fn(),
    onOpenItem: vi.fn(),
    onReschedule: vi.fn(),
    onOpenDay: vi.fn(),
    ...overrides,
  };
}

describe('TimeGrid task drop targets (step 4B)', () => {
  beforeEach(() => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  it('exposes drop targets on the day columns', () => {
    const { container } = render(<TimeGrid {...gridProps({ onTaskDrop: vi.fn() })} />);
    const columns = container.querySelectorAll('[data-cal-col]');
    expect(columns.length).toBe(2);
    // HTML5 drag-and-drop targets accept the Cortex task payload type.
    expect(columns[0].getAttribute('data-task-drop')).toBe('true');
  });

  it('dropping a task payload calls onTaskDrop with the task and the slot', async () => {
    const onTaskDrop = vi.fn();
    const { container } = render(<TimeGrid {...gridProps({ onTaskDrop })} />);
    const column = container.querySelector('[data-cal-col="2026-12-14"]') as HTMLElement;
    expect(column).not.toBeNull();

    // jsdom has no layout (all rects are 0), so stub the column geometry
    // on the prototype: 1152px tall = 24h, drop at y=480 is 10:00.
    const proto = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = () =>
      ({ top: 0, bottom: 1152, left: 0, right: 200, width: 200, height: 1152, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

    try {
      const dataTransfer = {
        getData: (type: string) =>
          type === TASK_DRAG_TYPE ? JSON.stringify({ id: 7, title: 'Write essay' }) : '',
        setData: vi.fn(),
        types: [TASK_DRAG_TYPE],
        dropEffect: 'none',
        effectAllowed: 'none',
      };

      // jsdom lacks DragEvent, so testing-library's drop falls back to a
      // bare Event without clientY. Dispatch a MouseEvent carrying the
      // payload + coordinates explicitly (React reads them the same way).
      const over = new MouseEvent('dragover', { bubbles: true, cancelable: true, clientX: 10, clientY: 480 });
      Object.defineProperty(over, 'dataTransfer', { value: dataTransfer });
      column.dispatchEvent(over);
      const drop = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: 10, clientY: 480 });
      Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer });
      column.dispatchEvent(drop);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = proto;
    }

    await waitFor(() => expect(onTaskDrop).toHaveBeenCalledTimes(1));
    const [task, slot] = onTaskDrop.mock.calls[0];
    expect(task).toMatchObject({ id: 7, title: 'Write essay' });
    // 480px of 1152px (24h) = 10:00.
    expect(slot.start.getHours()).toBe(10);
    expect(dateKeyOf(slot.start)).toBe('2026-12-14');
  });

  it('ignores drops without a task payload', async () => {
    const onTaskDrop = vi.fn();
    const { container } = render(<TimeGrid {...gridProps({ onTaskDrop })} />);
    const column = container.querySelector('[data-cal-col="2026-12-14"]') as HTMLElement;
    const dataTransfer = {
      getData: () => '',
      setData: vi.fn(),
      types: ['text/plain'],
      dropEffect: 'none',
      effectAllowed: 'none',
    };
    fireEvent.drop(column, { dataTransfer, clientX: 10, clientY: 480 });
    // Give any async handler a chance to (wrongly) fire.
    await new Promise(r => setTimeout(r, 50));
    expect(onTaskDrop).not.toHaveBeenCalled();
  });
});

function dateKeyOf(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Keep the api import referenced: the drop handler is expected to create
// the event through transport/api.createEvent via CalendarPage, which is
// covered end-to-end by the backend tests; here we pin the grid contract.
export const __taskDragType = TASK_DRAG_TYPE;
export type { api as _ApiUnused };
