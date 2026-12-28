import { useEffect, useRef } from 'react';

export interface DrillKeys {
  enabled: boolean;
  /** 1-9 pick option n (0-based index passed). */
  onChoose?: (index: number) => void;
  /** Enter, when focus is not on a button or field. */
  onSubmit?: () => void;
  /** Space, when focus is not on a button or field. */
  onFlip?: () => void;
}

const interactive = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON|A)$/.test(t.tagName));
const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/**
 * Keyboard-first session runner: 1-9 choose, Enter submits, Space flips. Never fires while the learner is
 * typing, while a modifier is held, or while an overlay owns the keyboard; Enter and Space on a focused
 * button keep their native meaning.
 */
export function useDrillKeys(keys: DrillKeys): void {
  const ref = useRef(keys);
  useEffect(() => { ref.current = keys; });
  useEffect(() => {
    if (!keys.enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const k = ref.current;
      if (!k.enabled || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (/^[1-9]$/.test(e.key) && k.onChoose) {
        k.onChoose(Number(e.key) - 1);
        e.preventDefault();
      } else if (e.key === 'Enter' && k.onSubmit && !interactive(e.target)) {
        k.onSubmit();
        e.preventDefault();
      } else if (e.key === ' ' && k.onFlip && !interactive(e.target)) {
        k.onFlip();
        e.preventDefault();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keys.enabled]);
}

/** Warn before a reload or tab close while `active` (the browser shows its own generic text). */
export function useLeaveWarning(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    const onBefore = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', onBefore);
    return () => window.removeEventListener('beforeunload', onBefore);
  }, [active]);
}
