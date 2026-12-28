import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { GLOBAL_SHORTCUTS, GO_SHORTCUTS, PAGE_SHORTCUTS, showKeys } from '../app/shortcuts';
import { HUBS } from '../app/nav';
import { on } from '../data/events';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import { resetSidebarState } from '../hooks/useSidebar';

const At = () => <div data-testid="at">{useLocation().pathname + useLocation().search}</div>;
const Host = () => {
  useKeyboardShortcuts();
  return <><At /><input aria-label="field" /></>;
};
const mount = () => render(<MemoryRouter><Host /></MemoryRouter>);
const press = (key: string, init: KeyboardEventInit = {}, target: Element | Window = window) => fireEvent.keyDown(target, { key, ...init });
const at = () => screen.getByTestId('at').textContent;

afterEach(() => { vi.useRealTimers(); localStorage.clear(); resetSidebarState(); });

describe('keyboard map', () => {
  it('has no duplicate chords and no go-to key shared by two pages', () => {
    const chords = [...GLOBAL_SHORTCUTS, ...PAGE_SHORTCUTS].map((b) => b.keys);
    expect(new Set(chords).size).toBe(chords.length);
    const keys = GO_SHORTCUTS.map((g) => g.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.every((k) => /^g[a-z]$/.test(k))).toBe(true);
  });

  it('every go-to path is a real hub or one of its tabs', () => {
    for (const g of GO_SHORTCUTS) {
      const [path, query = ''] = g.path.split('?');
      const hub = HUBS.find((h) => h.path === path);
      expect(hub, `${g.key} -> ${g.path}`).toBeDefined();
      const tab = new URLSearchParams(query).get('tab');
      if (tab) expect(hub!.tabs.some((t) => t.id === tab), `${g.key}: tab ${tab}`).toBe(true);
    }
  });

  it('shows Ctrl or Cmd for Mod', () => {
    expect(showKeys('Mod+K')).toMatch(/^(Ctrl|Cmd)\+K$/);
  });
});

describe('useKeyboardShortcuts', () => {
  it('g then a letter navigates, for every binding', () => {
    for (const g of GO_SHORTCUTS) {
      const { unmount } = mount();
      press('g');
      press(g.key[1]);
      expect(at(), g.key).toBe(g.path);
      unmount();
    }
  });

  it('a stray letter does not start a chord, and g times out', () => {
    vi.useFakeTimers();
    mount();
    press('x');
    press('t');
    expect(at()).toBe('/');
    press('g');
    vi.advanceTimersByTime(700);
    press('t');
    expect(at()).toBe('/');
  });

  it('ignores plain keys while typing, with a modifier, or while a modal is open', () => {
    mount();
    const field = screen.getByLabelText('field');
    press('g', {}, field);
    press('t', {}, field);
    expect(at()).toBe('/');
    press('g', { ctrlKey: true });
    press('t');
    expect(at()).toBe('/');
    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    document.body.append(modal);
    press('g');
    press('t');
    expect(at()).toBe('/');
    modal.remove();
  });

  it('? opens the help, Ctrl+Shift+A opens capture (even while typing)', () => {
    const help = vi.fn();
    const capture = vi.fn();
    const offs = [on('shell:shortcuts', help), on('shell:capture', capture)];
    mount();
    press('?', { shiftKey: true });
    expect(help).toHaveBeenCalledTimes(1);
    press('A', { ctrlKey: true, shiftKey: true }, screen.getByLabelText('field'));
    expect(capture).toHaveBeenCalledTimes(1);
    offs.forEach((o) => o());
  });

  it('[ toggles the stored sidebar state; / focuses a page search only if one exists', () => {
    mount();
    press('[');
    expect(JSON.parse(localStorage.getItem('cortex.sidebar') ?? '{}').collapsed).toBe(true);
    press('/');
    expect(document.activeElement).toBe(document.body);
    const search = document.createElement('input');
    search.setAttribute('data-page-search', '');
    document.body.append(search);
    press('/');
    expect(document.activeElement).toBe(search);
    search.remove();
  });
});
