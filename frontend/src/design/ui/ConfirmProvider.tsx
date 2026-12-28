import { lazy, Suspense, useCallback, useRef, useState, type ReactNode } from 'react';
import { ConfirmContext, type ConfirmFn, type ConfirmOptions } from './confirmContext';

// The confirmation dialog builds on the design-layer Dialog (Modal, focus trap and the
// Tooltip/Popover/Layout primitives). It loads on the first confirmation so those design forms
// stay out of the first load; the provider itself mounts synchronously, so children never suspend.
const ConfirmDialog = lazy(() => import('./Dialog').then((m) => ({ default: m.ConfirmDialog })));

interface Pending extends ConfirmOptions {
  resolve: (ok: boolean) => void;
}

/** Provides useConfirm(). One dialog at a time; a second call while open resolves the first as cancelled. */
export const ConfirmProvider = ({ children }: { children: ReactNode }) => {
  const [pending, setPending] = useState<Pending | null>(null);
  const current = useRef<Pending | null>(null);

  const confirm = useCallback<ConfirmFn>(
    (options) =>
      new Promise<boolean>((resolve) => {
        current.current?.resolve(false);
        const next = { ...options, resolve };
        current.current = next;
        setPending(next);
      }),
    [],
  );

  const settle = (ok: boolean) => {
    current.current?.resolve(ok);
    current.current = null;
    setPending(null);
  };

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending !== null && (
        <Suspense fallback={null}>
          <ConfirmDialog
            open
            title={pending.title}
            message={pending.message}
            confirmLabel={pending.confirmLabel}
            cancelLabel={pending.cancelLabel}
            tone={pending.tone}
            onConfirm={() => settle(true)}
            onCancel={() => settle(false)}
          />
        </Suspense>
      )}
    </ConfirmContext.Provider>
  );
};
