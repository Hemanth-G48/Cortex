import { vi } from 'vitest';
import type { ReactElement } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmProvider } from '../design/ui';
import { ToastContext } from '../hooks/ToastContext';
import { endpoints } from '../services/api';

type MockFn = ReturnType<typeof vi.fn>;

export interface AutomationEndpointMocks {
  workflows: MockFn;
  ceiling: MockFn;
  rules: { list: MockFn; set: MockFn };
  runs: { list: MockFn; get: MockFn; create: MockFn; pause: MockFn; resume: MockFn; cancel: MockFn; retry: MockFn };
  approvals: { list: MockFn; approve: MockFn; reject: MockFn };
  audit: { list: MockFn };
  events: { list: MockFn; retry: MockFn };
}

/** Typed view of the `endpoints.automation` mocks declared in each test file's vi.mock factory. */
export const automationApi = (endpoints as unknown as { automation: AutomationEndpointMocks }).automation;

/** Toast spy shared by renderAutomation (useMutation toasts go through ToastContext). */
export const toast = vi.fn();

/** Render a component with the providers the Automation Centre needs: toasts, confirm dialogs, router. */
export function renderAutomation(ui: ReactElement) {
  return render(
    <ToastContext.Provider value={{ toasts: [], toast, dismiss: () => {} }}>
      <ConfirmProvider>
        <MemoryRouter>{ui}</MemoryRouter>
      </ConfirmProvider>
    </ToastContext.Provider>,
  );
}

/** A promise whose settlement the test controls (loading-state tests). */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Simulate the browser's connection flag (useOnline reads navigator.onLine and online/offline events). */
export function setOnline(online: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', { value: online, configurable: true });
}
