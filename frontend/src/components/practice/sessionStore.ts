import { useCallback, useSyncExternalStore } from 'react';

/**
 * Tiny module-level store for a running practice session (a mock paper, an interview, a quiz).
 * Hub tabs unmount when you switch tab, so state kept in a component would be lost; state kept here
 * survives a tab change and is cleared when the session ends. It is not persisted across a reload
 * (the server already keeps mock progress for resume; `useLeaveWarning` covers a reload or tab close).
 */
const slots = new Map<string, unknown>();
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => { listeners.delete(l); };
};

type Update<T> = T | null | ((prev: T | null) => T | null);

export function useSession<T>(key: string): [T | null, (next: Update<T>) => void] {
  const value = useSyncExternalStore(subscribe, () => (slots.get(key) ?? null) as T | null, () => null);
  const set = useCallback((next: Update<T>) => {
    const prev = (slots.get(key) ?? null) as T | null;
    const resolved = typeof next === 'function' ? (next as (p: T | null) => T | null)(prev) : next;
    if (resolved === null) slots.delete(key);
    else slots.set(key, resolved);
    emit();
  }, [key]);
  return [value, set];
}

/** Test helper: forget every running session (module state would otherwise leak between tests). */
export const resetPracticeSessions = (): void => {
  slots.clear();
  emit();
};
