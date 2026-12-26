import { useEffect, useRef, type ReactNode } from 'react';

interface ClipScrollerProps {
  /** Accessible name for the scrollable region. */
  label: string;
  className: string;
  children: ReactNode;
}

/**
 * Horizontal card strip that clipped content can be reached in: keyboard-focusable named region.
 * It sets data-clip-start / data-clip-end on itself when content is hidden on that side, so the
 * stylesheet can fade that edge (F-08, F-07).
 */
export const ClipScroller = ({ label, className, children }: ClipScrollerProps) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      el.dataset.clipStart = String(el.scrollLeft > 1);
      el.dataset.clipEnd = String(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    // Card content changes the strip's scroll width without resizing the strip itself.
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    resize?.observe(el);
    const mutations = typeof MutationObserver !== 'undefined' ? new MutationObserver(update) : null;
    mutations?.observe(el, { childList: true, subtree: true, characterData: true });
    window.addEventListener('resize', update);
    return () => {
      el.removeEventListener('scroll', update);
      resize?.disconnect();
      mutations?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  return (
    <div ref={ref} className={className} role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
};
