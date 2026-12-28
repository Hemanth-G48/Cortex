import { useSyncExternalStore } from 'react';

/**
 * Sidebar preference (FRONTEND_ARCHITECTURE section 4): collapsed to an icon rail, and which of the seven
 * section groups are folded. Persisted in localStorage `cortex.sidebar`. One module-level store so the
 * sidebar, the top bar button, the `[` shortcut and the palette command all act on the same state.
 */
const KEY = 'cortex.sidebar';

export interface SidebarState {
  collapsed: boolean;
  /** Section ids the user folded. */
  closed: string[];
}

const read = (): SidebarState => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<SidebarState> | null;
    return { collapsed: raw?.collapsed === true, closed: Array.isArray(raw?.closed) ? raw.closed.filter((x) => typeof x === 'string') : [] };
  } catch {
    return { collapsed: false, closed: [] };
  }
};

let state: SidebarState = read();
const listeners = new Set<() => void>();

const set = (next: SidebarState) => {
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* private mode / quota: the choice still holds for this session */
  }
  listeners.forEach((l) => l());
};

export const toggleSidebar = (): void => set({ ...state, collapsed: !state.collapsed });

export const setSectionOpen = (id: string, open: boolean): void =>
  set({ ...state, closed: open ? state.closed.filter((x) => x !== id) : [...new Set([...state.closed, id])] });

/** Test hook: re-read storage after a test changed it. */
export const resetSidebarState = (): void => {
  state = read();
  listeners.forEach((l) => l());
};

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export const useSidebar = (): SidebarState => useSyncExternalStore(subscribe, () => state, () => state);
