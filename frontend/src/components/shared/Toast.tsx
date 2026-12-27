import { useState, useCallback, useRef, useEffect, type ReactNode } from 'react';
import { ToastContext, type Toast, type ToastOptions } from '../../hooks/ToastContext';
import { CircleAlert, CircleCheck, CircleX, Info } from '../../design/icons';

/* ── Provider ── */

let nextId = 0;

const ICON: Record<Toast['type'], ReactNode> = {
  success: <CircleCheck size={16} aria-hidden="true" />,
  error: <CircleX size={16} aria-hidden="true" />,
  warning: <CircleAlert size={16} aria-hidden="true" />,
  info: <Info size={16} aria-hidden="true" />,
};

const LABEL: Record<Toast['type'], string> = { success: 'Success', error: 'Error', warning: 'Warning', info: 'Notice' };

export const ToastProvider = ({ children }: { children: ReactNode }) => {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback(
    (message: string, type: Toast['type'] = 'info', options?: ToastOptions) => {
      const id = ++nextId;
      setToasts((prev) => [...prev, { id, message, type, action: options?.action }]);
      const duration = options?.duration ?? (options?.action ? 8000 : 3500);
      if (duration > 0) timers.current.set(id, setTimeout(() => dismiss(id), duration));
    },
    [dismiss],
  );

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((t) => clearTimeout(t));
  }, []);

  return (
    <ToastContext.Provider value={{ toasts, toast, dismiss }}>
      {children}
      <div className="toast-container" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`toast toast-${t.type}`}
            tabIndex={0}
            onClick={() => dismiss(t.id)}
            onKeyDown={(e) => {
              // Keys that belong to the action button must not dismiss the toast.
              if (e.target !== e.currentTarget) return;
              if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') {
                e.preventDefault();
                dismiss(t.id);
              }
            }}
          >
            <span className="toast-icon">{ICON[t.type]}</span>
            <span className="ds-sr-only">{LABEL[t.type]}:</span>
            <span className="toast-message">{t.message}</span>
            {t.action && (
              <button
                type="button"
                className="toast-action"
                onClick={(e) => {
                  e.stopPropagation();
                  t.action?.onAction();
                  dismiss(t.id);
                }}
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
};
