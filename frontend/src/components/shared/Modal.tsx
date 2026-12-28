import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Extra class on the dialog box, for a themed variant (e.g. `ht-pixel-corner`). */
  className?: string;
  /** Extra class on the overlay (design-layer Drawer aligns it to a side). */
  overlayClassName?: string;
  /** id of an element inside the dialog that describes it (aria-describedby). */
  describedBy?: string;
}

/**
 * Dialog primitive. Mounting it opens it; unmounting restores focus and scroll.
 * Escape and a click on the backdrop call `onClose`; Tab wraps inside the dialog.
 */
export const Modal = ({ title, onClose, children, className, overlayClassName, describedBy }: ModalProps) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const titleId = useId();
  // Captured in render: children with autoFocus take focus during commit, before this component's effects run (F-16).
  const [opener] = useState<HTMLElement | null>(() => document.activeElement as HTMLElement | null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Layout effect: the Escape listener must exist in the same commit that puts the dialog in the DOM.
  // A passive effect can run later, so an Escape in that gap was lost (DS-1).
  useLayoutEffect(() => {
    const previous = opener;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const dialog = dialogRef.current;
    (dialog?.querySelector<HTMLElement>(FOCUSABLE) ?? dialog)?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab' || !dialog) return;
      const items = dialog.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
      previous?.focus?.();
    };
  }, [opener]);

  // Portal to body: a transformed ancestor (.fade-in) would otherwise become the containing block (F-01).
  return createPortal(
    <div
      className={overlayClassName ? `modal-overlay ${overlayClassName}` : 'modal-overlay'}
      onClick={(e) => {
        if (e.target === e.currentTarget) onCloseRef.current();
      }}
    >
      <div ref={dialogRef} className={className ? `modal ${className}` : 'modal'} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={describedBy}>
        <h2 className="modal-title" id={titleId}>
          {title}
        </h2>
        {children}
      </div>
    </div>,
    document.body,
  );
};
