import { createContext, useContext, useEffect, type ReactNode } from 'react';

/** Lets a header-less tab put its actions into the hub's Page header. */
export const PageActionsContext = createContext<((actions: ReactNode) => void) | null>(null);

/**
 * Put the primary and secondary actions of a tab (or page) into the Page header slot.
 * `usePageActions(<Button>New task</Button>)`. Outside a Page it does nothing.
 * Re-run every render on purpose: the header must show the latest handlers.
 */
export function usePageActions(actions: ReactNode): void {
  const set = useContext(PageActionsContext);
  useEffect(() => {
    set?.(actions);
  });
  useEffect(() => () => set?.(null), [set]);
}
