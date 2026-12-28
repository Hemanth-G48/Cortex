import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import App from '../app/App';

// The shell (sidebar, quick capture, notifications, calendar reminders, profile) must not ask for the
// same thing twice on mount. Measured on the 404 route so no page adds its own requests.
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

// Minimal realistic answers, so the shell's follow-up requests (habit stats after the habit list) happen too.
function answer(url: string): unknown {
  if (/\/habits\/\d+\/stats/.test(url)) return { records_this_month: 1, days_missed: 0, is_new_record: false, streak_graph: [] };
  if (url.endsWith('/habits')) return [{ id: 1, name: 'Read' }, { id: 2, name: 'Run' }];
  if (url.endsWith('/kb/jobs')) return { items: [] };
  if (url.endsWith('/kb/health')) return { score: 80 };
  if (url.includes('auto-subjects/preview')) return { top_subjects: [] };
  if (url.endsWith('/profile')) return { user: { id: 1, name: 'Test', is_admin: false } };
  if (/\/(goals|tasks|assignments|exams|notifications|courses\/?)$/.test(url)) return [];
  return {};
}

describe('shell requests on mount', () => {
  let calls: string[];
  beforeEach(() => {
    calls = [];
    window.history.replaceState({}, '', '/no-such-route');
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${(init?.method ?? 'GET').toUpperCase()} ${url}`);
      return json(answer(String(url)));
    }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState({}, '', '/');
  });

  it('asks for nothing twice', async () => {
    render(<App />);
    await screen.findByRole('heading', { name: 'Page not found' });
    await new Promise((r) => setTimeout(r, 400));
    const dupes = calls.filter((c, i) => calls.indexOf(c) !== i);
    expect(dupes, `duplicate requests: ${dupes.join(', ')}\nall: ${calls.join('\n')}`).toEqual([]);
  });
});
