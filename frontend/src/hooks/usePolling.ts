import { useEffect, useRef } from 'react';

/**
 * Call `callback` every `intervalMs` while `enabled` is true.
 *
 * Ticks that fall while the tab is hidden are skipped; if any were skipped,
 * the callback runs once when the tab becomes visible again. The latest
 * callback is always used, so callers do not need to memoise it.
 */
export function usePolling(callback: () => void, intervalMs: number, enabled = true): void {
  const latest = useRef(callback);

  useEffect(() => {
    latest.current = callback;
  });

  useEffect(() => {
    if (!enabled) return;
    let missed = false;
    const tick = () => {
      if (document.hidden) {
        missed = true;
        return;
      }
      latest.current();
    };
    const onVisibility = () => {
      if (!document.hidden && missed) {
        missed = false;
        latest.current();
      }
    };
    const timer = window.setInterval(tick, intervalMs);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [intervalMs, enabled]);
}
