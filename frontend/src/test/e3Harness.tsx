import type { ReactElement } from 'react';
import { vi } from 'vitest';
import { ConfirmProvider } from '../design/ui';
import { ToastContext } from '../hooks/ToastContext';
import { renderInHub, type RenderInHubOptions } from './renderInHub';

/** Local YYYY-MM-DD, `offset` days from today (tests must not depend on the calendar date). */
export const day = (offset: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** renderInHub plus a recording toast and the confirm provider mounted in main.tsx. */
export function renderE3(ui: ReactElement, opts: RenderInHubOptions) {
  const toast = vi.fn();
  const view = renderInHub(
    <ToastContext.Provider value={{ toasts: [], toast, dismiss: () => {} }}>
      <ConfirmProvider>{ui}</ConfirmProvider>
    </ToastContext.Provider>,
    opts,
  );
  return { ...view, toast };
}
