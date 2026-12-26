import { useLayoutEffect, useRef, type RefObject } from 'react';

// Escape closes an inline form and returns focus to the control that opened it.
// The listener is on the document and attached in the commit that shows the form, so Escape works
// straight after the toggle is clicked, not only from inside a field (a passive effect can miss that key).
export const useInlineFormEscape = (open: boolean, close: () => void, returnFocusTo: RefObject<HTMLElement | null>) => {
  const closeRef = useRef(close);
  useLayoutEffect(() => {
    closeRef.current = close;
  });

  useLayoutEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Focus first: the field is about to unmount, and focus must not fall to body.
      returnFocusTo.current?.focus();
      closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, returnFocusTo]);
};
