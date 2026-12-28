import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
// @ts-expect-error the app tsconfig has no Node types; this test only runs under Node.
import { readFileSync } from 'node:fs';
import { ThemeSwitcher } from '../components/shared/ThemeSwitcher';
import { ACCENT_KEY, DEFAULT_THEME_PREF, LEGACY_ACCENT, LEGACY_THEME_KEY, THEME_KEY, initTheme, readAccent, readThemePref, resolveTheme } from '../design/theme';

const html = document.documentElement;
// A variable path keeps Vite from rewriting the URL into an asset.
const rel = '../../index.html';
const indexHtml = readFileSync(new URL(rel, import.meta.url), 'utf8') as string;
const prePaint = indexHtml.match(/<script>([\s\S]*?)<\/script>/)![1];

const setDark = (dark: boolean) =>
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('dark') ? dark : false, addEventListener: () => {}, removeEventListener: () => {} }));

beforeEach(() => {
  localStorage.clear();
  ['data-theme', 'data-theme-pref', 'data-accent'].forEach((a) => html.removeAttribute(a));
  setDark(false);
});
afterEach(() => vi.unstubAllGlobals());

const runPrePaint = () => new Function(prePaint)();
const attrs = () => ({ theme: html.getAttribute('data-theme'), pref: html.getAttribute('data-theme-pref'), accent: html.getAttribute('data-accent') });

describe('theme model', () => {
  it('defaults to DEFAULT_THEME_PREF (dark during migration) + indigo; system follows the OS', () => {
    setDark(true);
    expect(readThemePref()).toBe(DEFAULT_THEME_PREF);
    expect(DEFAULT_THEME_PREF).toBe('dark');
    expect(readAccent()).toBe('indigo');
    expect(resolveTheme('system')).toBe('dark');
    setDark(false);
    expect(resolveTheme('system')).toBe('light');
  });

  it('migrates every legacy theme id: dark + the mapped accent (nothing is lost silently)', () => {
    for (const [legacy, accent] of Object.entries(LEGACY_ACCENT)) {
      localStorage.clear();
      localStorage.setItem(LEGACY_THEME_KEY, legacy);
      expect(readThemePref()).toBe('dark');
      expect(readAccent()).toBe(accent);
    }
    expect(Object.keys(LEGACY_ACCENT).sort()).toEqual(['curriculum', 'cyberpunk', 'fitness-hub', 'habit-tracker', 'life-planner', 'quest-centre', 'rpg', 'student-os', 'vault']);
  });

  it('initTheme applies attributes and persists the migrated choice', () => {
    localStorage.setItem(LEGACY_THEME_KEY, 'cyberpunk');
    initTheme();
    expect(attrs()).toEqual({ theme: 'dark', pref: 'dark', accent: 'teal' });
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(localStorage.getItem(ACCENT_KEY)).toBe('teal');
  });

  it('ignores garbage in storage', () => {
    localStorage.setItem(THEME_KEY, 'neon');
    localStorage.setItem(ACCENT_KEY, 'hotpink');
    expect(readThemePref()).toBe(DEFAULT_THEME_PREF);
    expect(readAccent()).toBe('indigo');
  });
});

describe('pre-paint script (index.html) matches theme.ts for every stored state', () => {
  const cases: [string, Record<string, string>, boolean][] = [
    ['fresh install, OS light', {}, false],
    ['fresh install, OS dark', {}, true],
    ['stored system, OS light', { [THEME_KEY]: 'system' }, false],
    ['explicit light, OS dark', { [THEME_KEY]: 'light', [ACCENT_KEY]: 'green' }, true],
    ['explicit dark', { [THEME_KEY]: 'dark', [ACCENT_KEY]: 'rose' }, false],
    ['system, OS dark', { [THEME_KEY]: 'system', [ACCENT_KEY]: 'blue' }, true],
    ['legacy rpg', { [LEGACY_THEME_KEY]: 'rpg' }, false],
    ['legacy curriculum', { [LEGACY_THEME_KEY]: 'curriculum' }, true],
    ['garbage', { [THEME_KEY]: 'x', [ACCENT_KEY]: 'y' }, false],
  ];
  it.each(cases)('%s', (_n, stored, dark) => {
    setDark(dark);
    Object.entries(stored).forEach(([k, v]) => localStorage.setItem(k, v));
    runPrePaint();
    const fromScript = attrs();
    ['data-theme', 'data-theme-pref', 'data-accent'].forEach((a) => html.removeAttribute(a));
    initTheme();
    expect(attrs()).toEqual(fromScript);
  });

  it('runs synchronously in <head> before the app bundle (no flash)', () => {
    expect(indexHtml.indexOf('<script>')).toBeLessThan(indexHtml.indexOf('type="module"'));
  });
});

describe('ThemeSwitcher', () => {
  it('switches mode and accent, marks the pressed choice, and persists', () => {
    initTheme();
    render(<ThemeSwitcher />);
    fireEvent.click(screen.getByRole('button', { name: 'Dark' }));
    expect(attrs().theme).toBe('dark');
    expect(screen.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    fireEvent.click(screen.getByRole('button', { name: 'Teal accent' }));
    expect(attrs().accent).toBe('teal');
    expect(screen.getByRole('button', { name: 'Teal accent' })).toHaveAttribute('aria-pressed', 'true');
    act(() => fireEvent.click(screen.getByRole('button', { name: 'System' })));
    expect(html.getAttribute('data-theme-pref')).toBe('system');
  });

  it('lists every accent with a text name (never colour alone)', () => {
    initTheme();
    render(<ThemeSwitcher />);
    for (const name of ['Indigo', 'Blue', 'Teal', 'Green', 'Rose', 'Amber']) expect(screen.getByRole('button', { name: `${name} accent` })).toBeInTheDocument();
  });
});
