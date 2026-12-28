import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { GO_SHORTCUTS } from '../app/shortcuts';
import { emit } from '../data/events';
import { toggleSidebar } from './useSidebar';

// Re-exported so older imports keep resolving; the map itself lives in app/shortcuts.ts.
export { GO_SHORTCUTS, GLOBAL_SHORTCUTS } from '../app/shortcuts';

interface Options {
  /** Defaults to opening the shortcut dialog through the shell event. */
  onShortcutHelp?: () => void;
  onQuickCapture?: () => void;
}

const typing = (target: EventTarget | null): boolean => {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

/**
 * Global keys (map in app/shortcuts.ts). The command palette (Mod+K, Ctrl+Shift+K) and the Assistant (Mod+J) listen for
 * their own chords next to their components.
 *   Ctrl+Shift+A  quick capture (works while typing)
 *   ?  help       [  sidebar      /  page search      g then a letter  go to
 * Plain keys never fire while typing, while a modal dialog is open, or with Ctrl/Alt/Cmd held. The `g` buffer starts
 * only on `g`, so a stray letter cannot swallow the next chord.
 */
export const useKeyboardShortcuts = ({ onShortcutHelp, onQuickCapture }: Options = {}) => {
  const navigate = useNavigate();
  const pendingG = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cbRef = useRef({ onShortcutHelp, onQuickCapture });
  cbRef.current = { onShortcutHelp, onQuickCapture };

  useEffect(() => {
    const clearG = () => {
      pendingG.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
    };

    const handleKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const modalOpen = !!document.querySelector('[aria-modal="true"]');

      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
        if (modalOpen || (e.target as HTMLElement | null)?.closest?.('[data-shortcuts="off"]')) return;
        e.preventDefault();
        (cbRef.current.onQuickCapture ?? (() => emit('shell:capture', {})))();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || modalOpen || typing(e.target)) return;

      // `?` is Shift+/ on US layouts, so Shift is expected here.
      if (e.key === '?') {
        e.preventDefault();
        clearG();
        (cbRef.current.onShortcutHelp ?? (() => emit('shell:shortcuts')))();
        return;
      }
      if (e.key === '[') {
        e.preventDefault();
        toggleSidebar();
        return;
      }
      if (e.key === '/') {
        // Only pages that mount a search field marked `data-page-search` get this key, so it is never a dead shortcut.
        const field = document.querySelector<HTMLInputElement>('input[data-page-search]');
        if (field) {
          e.preventDefault();
          field.focus();
          field.select();
        }
        return;
      }

      const key = e.key.toLowerCase();
      if (!/^[a-z]$/.test(key)) return;

      if (!pendingG.current) {
        if (key !== 'g') return;
        pendingG.current = true;
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(clearG, 600);
        return;
      }
      clearG();
      const match = GO_SHORTCUTS.find((s) => s.key === `g${key}`);
      if (match) {
        e.preventDefault();
        navigate(match.path);
      }
    };

    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('keydown', handleKey);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [navigate]);
};
