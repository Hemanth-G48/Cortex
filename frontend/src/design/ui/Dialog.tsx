import { useCallback, useId, useRef, useState, type ReactNode } from 'react';
import { Modal } from '../../components/shared/Modal';
import { Button } from './Button';
import { ConfirmContext, type ConfirmFn, type ConfirmOptions } from './confirmContext';
import { cx } from './cx';

export interface DialogProps {
  open: boolean;
  title: string;
  /** Short explanation under the title. Linked with aria-describedby. */
  description?: ReactNode;
  onClose: () => void;
  /** While true Escape and backdrop clicks are ignored (a request is in flight). Disable your own buttons too. */
  busy?: boolean;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** Footer actions, right-aligned: put Cancel first, the primary action last. */
  footer?: ReactNode;
  children?: ReactNode;
}

/**
 * Modal dialog built ON shared/Modal: portal, Escape, Tab trap, focus return to the opener, scroll lock
 * (DS-1 / A11Y-14 decisions unchanged: the AI panel is not a Dialog). Mounted only while `open`.
 */
export const Dialog = ({ open, title, description, onClose, busy = false, size = 'md', footer, children }: DialogProps) => {
  const descId = useId();
  if (!open) return null;
  return (
    <Modal
      title={title}
      onClose={busy ? () => {} : onClose}
      className={cx('ds-dialog', `ds-dialog-${size}`)}
      describedBy={description ? descId : undefined}
    >
      {description && (
        <p id={descId} className="ds-dialog-desc">
          {description}
        </p>
      )}
      {children && <div className="ds-dialog-body">{children}</div>}
      {footer && <div className="ds-dialog-footer">{footer}</div>}
    </Modal>
  );
};

export interface DrawerProps extends Omit<DialogProps, 'size'> {
  side?: 'right' | 'left';
  size?: 'sm' | 'md' | 'lg';
}

/** Side panel for detail/edit without leaving the page. Same behaviour contract as Dialog. */
export const Drawer = ({ open, title, description, onClose, busy = false, side = 'right', size = 'md', footer, children }: DrawerProps) => {
  const descId = useId();
  if (!open) return null;
  return (
    <Modal
      title={title}
      onClose={busy ? () => {} : onClose}
      className={cx('ds-drawer', `ds-drawer-${size}`)}
      overlayClassName={cx('ds-drawer-overlay', `ds-drawer-overlay-${side}`)}
      describedBy={description ? descId : undefined}
    >
      {description && (
        <p id={descId} className="ds-dialog-desc">
          {description}
        </p>
      )}
      <div className="ds-drawer-body">{children}</div>
      {footer && <div className="ds-dialog-footer">{footer}</div>}
    </Modal>
  );
};

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
  /** Disables the buttons and shows a spinner on Confirm while an async action runs. */
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Controlled confirmation. Prefer `useConfirm()` for the typical "await confirm(...)" flow. */
export const ConfirmDialog = ({ open, title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', tone = 'default', busy = false, onConfirm, onCancel }: ConfirmDialogProps) => (
  <Dialog
    open={open}
    title={title}
    description={message}
    size="sm"
    busy={busy}
    onClose={onCancel}
    footer={
      <>
        <Button variant="secondary" onClick={onCancel} disabled={busy}>
          {cancelLabel}
        </Button>
        <Button variant={tone === 'danger' ? 'danger' : 'primary'} onClick={onConfirm} loading={busy}>
          {confirmLabel}
        </Button>
      </>
    }
  />
);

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
      <ConfirmDialog
        open={pending !== null}
        title={pending?.title ?? ''}
        message={pending?.message}
        confirmLabel={pending?.confirmLabel}
        cancelLabel={pending?.cancelLabel}
        tone={pending?.tone}
        onConfirm={() => settle(true)}
        onCancel={() => settle(false)}
      />
    </ConfirmContext.Provider>
  );
};
