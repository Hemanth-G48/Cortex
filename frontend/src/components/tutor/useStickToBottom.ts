import { useCallback, useEffect, useRef, type RefObject } from 'react';

/**
 * Keep a scroll container pinned to its newest content while the reader is at the bottom, and leave
 * the scroll position alone once they scroll up. At most one scroll per animation frame, not one per
 * streamed token (PERF-5). Without a sentinel `scrollTo` runs on the container, so the page itself never scrolls.
 */
export function useStickToBottom(ref: RefObject<HTMLElement | null>, deps: unknown[], endRef?: RefObject<HTMLElement | null>) {
  const stuck = useRef(true);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  }, [ref]);

  /** Force the next scroll (the reader just sent something). */
  const follow = useCallback(() => {
    stuck.current = true;
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const el = ref.current;
      if (!el || !stuck.current) return;
      // A sentinel at the end of the thread (AIChat) or the container itself (Tutor).
      if (endRef?.current) endRef.current.scrollIntoView?.({ behavior: 'smooth', block: 'end' });
      else el.scrollTo?.({ top: el.scrollHeight });
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { onScroll, follow };
}
