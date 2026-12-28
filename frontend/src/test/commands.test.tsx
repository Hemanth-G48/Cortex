import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildCommands, filterCommands, hitPath, pushRecent, readRecent, scoreCommand } from '../app/commands';
import { HUBS } from '../app/nav';
import { on } from '../data/events';
import { invalidateAll } from '../data/cache';

const openAIChat = vi.fn();
vi.mock('../data/cache', async (orig) => ({ ...(await orig<typeof import('../data/cache')>()), invalidateAll: vi.fn() }));
vi.mock('../components/assistant/assistantBus', () => ({ openAIChat: (p?: string) => openAIChat(p) }));

const cmds = buildCommands({ isAdmin: false, dev: false });
const byId = (id: string) => cmds.find((c) => c.id === id)!;
const navigate = vi.fn();
const run = (id: string, query = '') => byId(id).run({ navigate, query });

beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });

describe('palette commands', () => {
  it('has a command for every hub and every real tab', () => {
    for (const h of HUBS) {
      expect(byId(`go:${h.id}`), h.id).toBeDefined();
      for (const t of h.tabs.filter((t) => !t.planned && !t.adminOnly)) expect(byId(`go:${h.id}:${t.id}`), `${h.id}:${t.id}`).toBeDefined();
    }
  });

  it('hides admin-only tabs from a non-admin and the design page outside dev', () => {
    const adminTabs = HUBS.flatMap((h) => h.tabs.filter((t) => t.adminOnly).map((t) => `go:${h.id}:${t.id}`));
    expect(adminTabs.length).toBeGreaterThan(0);
    for (const id of adminTabs) expect(cmds.some((c) => c.id === id)).toBe(false);
    const admin = buildCommands({ isAdmin: true, dev: true });
    for (const id of [...adminTabs, 'go:design-system']) expect(admin.some((c) => c.id === id)).toBe(true);
    expect(cmds.some((c) => c.id === 'go:design-system')).toBe(false);
  });

  it('navigation commands navigate to the hub or hub tab', () => {
    run('go:courses');
    expect(navigate).toHaveBeenLastCalledWith('/courses');
    run('go:courses:timetable');
    expect(navigate).toHaveBeenLastCalledWith('/courses?tab=timetable');
  });

  it('New task / assignment / note open quick capture on that tab', () => {
    const seen: unknown[] = [];
    const off = on('shell:capture', (d) => seen.push(d));
    run('new:task'); run('new:assignment'); run('new:note');
    off();
    expect(seen).toEqual([{ kind: 'task' }, { kind: 'assignment' }, { kind: 'note' }]);
  });

  it('Ask the Assistant passes the typed text; Search the vault deep-links with it', () => {
    run('ai:ask', 'what is a heap');
    expect(openAIChat).toHaveBeenCalledWith('what is a heap');
    run('ai:ask');
    expect(openAIChat).toHaveBeenLastCalledWith(undefined);
    run('search:vault', 'big o & n');
    expect(navigate).toHaveBeenLastCalledWith('/knowledge-base?tab=search&q=big%20o%20%26%20n');
  });

  it('theme commands write the stored preference', () => {
    run('theme:light');
    expect(localStorage.getItem('cortex-theme')).toBe('light');
    run('theme:system');
    expect(localStorage.getItem('cortex-theme')).toBe('system');
  });

  it('shortcuts and sidebar commands reach their owners; reload refetches everything', () => {
    const help = vi.fn();
    const off = on('shell:shortcuts', help);
    run('app:shortcuts');
    off();
    expect(help).toHaveBeenCalled();
    run('app:sidebar');
    expect(JSON.parse(localStorage.getItem('cortex.sidebar') ?? '{}').collapsed).toBe(true);
    run('app:reload');
    expect(invalidateAll).toHaveBeenCalledTimes(1);
  });
});

describe('palette ranking and recents', () => {
  it('matches legacy page names through keywords', () => {
    const hits = filterCommands(cmds, 'pomodoro', true).map((c) => c.id);
    expect(hits).toContain('go:my-day:focus');
  });

  it('ranks an exact or prefix title above a substring, and query-taking commands last', () => {
    const r = filterCommands(cmds, 'tasks', true);
    expect(r[0].id).toBe('go:tasks');
    const any = filterCommands(cmds, 'zzzqq', true).map((c) => c.id);
    expect(any).toEqual(['ai:ask', 'search:vault']);
    expect(scoreCommand(byId('go:tasks'), '')).toBe(1);
  });

  it('offline hides commands that need the backend', () => {
    const ids = filterCommands(cmds, '', false).map((c) => c.id);
    expect(ids).not.toContain('ai:ask');
    expect(ids).not.toContain('app:reload');
    expect(ids).toContain('go:tasks');
  });

  it('keeps the last five distinct recents, newest first', () => {
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'c']) pushRecent(id);
    expect(readRecent()).toEqual(['c', 'f', 'e', 'd', 'b']);
    localStorage.setItem('cortex.palette.recent', '{bad');
    expect(readRecent()).toEqual([]);
  });

  it('maps search hits to real routes (the backend urls are wrong)', () => {
    expect(hitPath({ domain: 'tasks', id: 1 }, 'q')).toBe('/tasks');
    expect(hitPath({ domain: 'subjects', id: 7 }, 'q')).toBe('/subjects/7');
    expect(hitPath({ domain: 'units', id: 3 }, 'q')).toBe('/units/3');
    expect(hitPath({ domain: 'notes', id: 3 }, 'q')).toBe('/knowledge-base?tab=notes');
    expect(hitPath({ domain: 'vault', id: 3 }, 'a b')).toBe('/knowledge-base?tab=search&q=a%20b');
  });
});
