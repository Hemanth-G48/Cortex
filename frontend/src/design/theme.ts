import { useSyncExternalStore } from 'react';

/**
 * Theme + accent manager. The pre-paint script in index.html applies the same logic before first paint
 * (no flash); this module is the runtime owner afterwards. <html> carries:
 *   data-theme='light'|'dark'              resolved theme (what tokens.css reads)
 *   data-theme-pref='light'|'dark'|'system' the user's choice
 *   data-accent='indigo|blue|teal|green|rose|amber'
 */
export type ThemePref = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';
export type Accent = 'indigo' | 'blue' | 'teal' | 'green' | 'rose' | 'amber';

export const THEME_KEY = 'cortex-theme';
export const ACCENT_KEY = 'cortex-accent';
/** Pre-redesign key. Read once to migrate; never written again. */
export const LEGACY_THEME_KEY = 'student-os-theme';

export const THEME_PREFS: readonly ThemePref[] = ['light', 'dark', 'system'];
export const ACCENTS: readonly Accent[] = ['indigo', 'blue', 'teal', 'green', 'rose', 'amber'];
export const DEFAULT_ACCENT: Accent = 'indigo';
/**
 * Preference used when nothing is stored. 'dark' while pages are still being migrated: most of the 71 routes
 * carry dark-era hex colours in inline styles that read badly on light surfaces. Flip to 'system' in Stage I
 * once the page migration removed them (DESIGN_SYSTEM.md §9). Users can already pick Light or System.
 */
export const DEFAULT_THEME_PREF: ThemePref = 'dark';

/** What each of the 9 legacy themes became (DESIGN_SYSTEM.md §3). Legacy users were all on dark. */
export const LEGACY_ACCENT: Record<string, Accent> = {
  'student-os': 'rose',
  rpg: 'amber',
  vault: 'blue',
  'life-planner': 'rose',
  'quest-centre': 'amber',
  'habit-tracker': 'amber',
  'fitness-hub': 'blue',
  cyberpunk: 'teal',
  curriculum: 'indigo',
};

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode / quota: the choice still applies for this session */
  }
};

const isPref = (v: string | null): v is ThemePref => v === 'light' || v === 'dark' || v === 'system';
const isAccent = (v: string | null): v is Accent => ACCENTS.includes(v as Accent);

export const readThemePref = (): ThemePref => {
  const stored = read(THEME_KEY);
  return isPref(stored) ? stored : DEFAULT_THEME_PREF;
};

export const readAccent = (): Accent => {
  const stored = read(ACCENT_KEY);
  if (isAccent(stored)) return stored;
  const legacy = read(LEGACY_THEME_KEY);
  return (legacy && LEGACY_ACCENT[legacy]) || DEFAULT_ACCENT;
};

const systemDark = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;

export const resolveTheme = (pref: ThemePref): ResolvedTheme => (pref === 'system' ? (systemDark() ? 'dark' : 'light') : pref);

interface Snapshot {
  pref: ThemePref;
  resolved: ResolvedTheme;
  accent: Accent;
}

let snapshot: Snapshot = { pref: 'system', resolved: 'light', accent: DEFAULT_ACCENT };
const listeners = new Set<() => void>();

const apply = (next: Snapshot) => {
  const root = document.documentElement;
  root.setAttribute('data-theme', next.resolved);
  root.setAttribute('data-theme-pref', next.pref);
  root.setAttribute('data-accent', next.accent);
  root.style.colorScheme = next.resolved;
  snapshot = next;
  listeners.forEach((l) => l());
};

const refresh = (pref: ThemePref, accent: Accent) => apply({ pref, accent, resolved: resolveTheme(pref) });

let watching = false;
/**
 * Call once at startup (main.tsx). Applies the stored choice (migrating the legacy key once), and follows
 * the OS while the preference is 'system'.
 */
export const initTheme = () => {
  const pref = readThemePref();
  const accent = readAccent();
  // One-time migration: persist the new keys so the legacy key is no longer consulted.
  if (!isPref(read(THEME_KEY))) write(THEME_KEY, pref);
  if (!isAccent(read(ACCENT_KEY))) write(ACCENT_KEY, accent);
  refresh(pref, accent);
  if (!watching && typeof matchMedia === 'function') {
    watching = true;
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (snapshot.pref === 'system') refresh('system', snapshot.accent);
    });
  }
};

export const setThemePref = (pref: ThemePref) => {
  write(THEME_KEY, pref);
  refresh(pref, snapshot.accent);
};

export const setAccent = (accent: Accent) => {
  write(ACCENT_KEY, accent);
  refresh(snapshot.pref, accent);
};

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};

/** `const { pref, resolved, accent } = useTheme()`; setters are module functions (setThemePref, setAccent). */
export const useTheme = (): Snapshot => useSyncExternalStore(subscribe, () => snapshot);
