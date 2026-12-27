import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';

export function Chip({ label, color }: { label: string; color: string }) {
  return (
    <span
      style={{
        fontSize: '0.68rem',
        fontWeight: 700,
        textTransform: 'uppercase',
        letterSpacing: '0.04em',
        color,
        background: `color-mix(in srgb, ${color} 10%, transparent)`,
        padding: '0.15rem 0.5rem',
        borderRadius: '999px',
        whiteSpace: 'nowrap',
      }}
    >
      {label}
    </span>
  );
}

/** A failed request, with a way to try again. */
export function InlineError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div
      role="alert"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '0.75rem',
        flexWrap: 'wrap',
        padding: '0.6rem 1rem',
        borderRadius: 8,
        marginBottom: '0.75rem',
        border: '1px solid #ef444455',
        background: '#ef444411',
        fontSize: '0.82rem',
      }}
    >
      <span style={{ flex: 1, minWidth: 160 }}>{message}</span>
      {onRetry && (
        <button type="button" className="btn btn-sm btn-ghost" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Wider layout, for the document drawer. */
  large?: boolean;
  style?: CSSProperties;
  /** While true, Escape and the backdrop do not close the dialog. */
  locked?: boolean;
}

/**
 * Dialog shell on the existing `modal-overlay` / `modal` styles.
 *
 * Escape or a click on the backdrop closes it. Focus moves into the dialog
 * when it opens, Tab stays inside it, and focus returns to whatever opened it.
 */
export function Modal({ title, onClose, children, large, style, locked }: ModalProps) {
  const titleId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  const isLocked = useRef(locked);
  // Captured in render: a child with autoFocus takes focus before this component's effects run.
  const [opener] = useState<HTMLElement | null>(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );

  useEffect(() => {
    close.current = onClose;
    isLocked.current = locked;
  });

  useEffect(() => {
    dialog.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isLocked.current) return;
        e.stopPropagation();
        close.current();
        return;
      }
      if (e.key !== 'Tab' || !dialog.current) return;
      const items = Array.from(dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const outside = !dialog.current.contains(active);
      if (e.shiftKey && (active === first || active === dialog.current || outside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || outside)) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      opener?.focus();
    };
  }, [opener]);

  return (
    <div className="modal-overlay" onClick={() => !locked && onClose()}>
      <div
        ref={dialog}
        className={large ? 'modal modal-lg' : 'modal'}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        style={style}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="modal-title">
          {title}
        </h2>
        {children}
      </div>
    </div>
  );
}
