import { createContext } from 'react';

interface ToastAction {
  /** Visible text of the action button, e.g. "Undo". */
  label: string;
  /** Runs once; the toast is dismissed afterwards. */
  onAction: () => void;
}

interface ToastOptions {
  /** One action button (typically Undo). A toast with an action stays longer (8 s) unless `duration` is set. */
  action?: ToastAction;
  /** Milliseconds before auto-dismiss. Default 3500 (8000 with an action). 0 = until dismissed. */
  duration?: number;
}

interface Toast {
  id: number;
  message: string;
  type: 'success' | 'error' | 'info' | 'warning';
  action?: ToastAction;
}

interface ToastCtx {
  toasts: Toast[];
  toast: (message: string, type?: Toast['type'], options?: ToastOptions) => void;
  dismiss: (id: number) => void;
}

export const ToastContext = createContext<ToastCtx>({ toasts: [], toast: () => {}, dismiss: () => {} });
export type { Toast, ToastAction, ToastOptions, ToastCtx };
