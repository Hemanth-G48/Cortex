import { useLayoutEffect, useState, type RefObject } from 'react';

export type Placement = 'top' | 'bottom' | 'right' | 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end';

export interface Position {
  top: number;
  left: number;
  placement: Placement;
}

const GAP = 6;
const MARGIN = 8;

/**
 * Positions a `position: fixed` floating element next to an anchor. Flips top/bottom when there is no room and
 * clamps horizontally to the viewport. Recomputed on scroll and resize while open. Own code: no dependency.
 */
export const useAnchoredPosition = (
  anchor: RefObject<HTMLElement | null>,
  floating: RefObject<HTMLElement | null>,
  open: boolean,
  placement: Placement = 'bottom-start',
): Position | null => {
  const [pos, setPos] = useState<Position | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const compute = () => {
      const a = anchor.current?.getBoundingClientRect();
      const f = floating.current?.getBoundingClientRect();
      if (!a || !f) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (placement === 'right') {
        const rTop = Math.max(MARGIN, Math.min(a.top + a.height / 2 - f.height / 2, vh - f.height - MARGIN));
        const rLeft = a.right + GAP;
        setPos((prev) => (prev && prev.top === rTop && prev.left === rLeft && prev.placement === placement ? prev : { top: rTop, left: rLeft, placement }));
        return;
      }
      let side: 'top' | 'bottom' = placement.startsWith('top') ? 'top' : 'bottom';
      if (side === 'bottom' && a.bottom + GAP + f.height > vh - MARGIN && a.top - GAP - f.height > MARGIN) side = 'top';
      else if (side === 'top' && a.top - GAP - f.height < MARGIN && a.bottom + GAP + f.height <= vh - MARGIN) side = 'bottom';
      const top = side === 'bottom' ? a.bottom + GAP : a.top - GAP - f.height;
      let left: number;
      if (placement.endsWith('-start')) left = a.left;
      else if (placement.endsWith('-end')) left = a.right - f.width;
      else left = a.left + a.width / 2 - f.width / 2;
      left = Math.max(MARGIN, Math.min(left, vw - f.width - MARGIN));
      setPos((prev) => (prev && prev.top === top && prev.left === left && prev.placement === placement ? prev : { top, left, placement }));
    };
    compute();
    window.addEventListener('resize', compute);
    window.addEventListener('scroll', compute, true);
    return () => {
      window.removeEventListener('resize', compute);
      window.removeEventListener('scroll', compute, true);
    };
  }, [open, placement, anchor, floating]);

  return pos;
};
