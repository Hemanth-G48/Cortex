import { cloneElement, useCallback, useEffect, useId, useRef, useState, type FocusEvent, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useAnchoredPosition, type Placement } from './floating';

export interface TooltipProps {
  /** Short text (a label or hint). Not for essential information or interactive content: use Popover. */
  content: ReactNode;
  /** The trigger: one focusable element. It receives aria-describedby. */
  children: ReactElement<Record<string, unknown>>;
  placement?: Extract<Placement, 'top' | 'bottom' | 'right'>;
  /** Hover delay in ms (focus shows immediately). */
  delay?: number;
}

/**
 * WCAG 1.4.13: appears on hover AND keyboard focus, stays while the pointer is over it, and Escape dismisses
 * it without moving focus.
 */
export const Tooltip = ({ content, children, placement = 'top', delay = 400 }: TooltipProps) => {
  const id = useId();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLElement | null>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pos = useAnchoredPosition(anchorRef, tipRef, open, placement);

  const show = useCallback(
    (wait: number) => {
      clearTimeout(timer.current);
      if (wait <= 0) setOpen(true);
      else timer.current = setTimeout(() => setOpen(true), wait);
    },
    [],
  );
  const hide = useCallback(() => {
    clearTimeout(timer.current);
    setOpen(false);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, hide]);

  const own = children.props as {
    onMouseEnter?: (e: MouseEvent) => void;
    onMouseLeave?: (e: MouseEvent) => void;
    onFocus?: (e: FocusEvent) => void;
    onBlur?: (e: FocusEvent) => void;
    'aria-describedby'?: string;
    ref?: ((el: HTMLElement | null) => void) | { current: HTMLElement | null };
  };

  return (
    <>
      {cloneElement(children, {
        ref: (el: HTMLElement | null) => {
          anchorRef.current = el;
          const ownRef = own.ref;
          if (typeof ownRef === 'function') ownRef(el);
          else if (ownRef) ownRef.current = el;
        },
        'aria-describedby': open ? [own['aria-describedby'], id].filter(Boolean).join(' ') : own['aria-describedby'],
        onMouseEnter: (e: MouseEvent) => {
          own.onMouseEnter?.(e);
          show(delay);
        },
        onMouseLeave: (e: MouseEvent) => {
          own.onMouseLeave?.(e);
          hide();
        },
        onFocus: (e: FocusEvent) => {
          own.onFocus?.(e);
          show(0);
        },
        onBlur: (e: FocusEvent) => {
          own.onBlur?.(e);
          hide();
        },
      })}
      {open &&
        createPortal(
          <div
            ref={tipRef}
            id={id}
            role="tooltip"
            className="ds-tooltip"
            style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
            onMouseEnter={() => clearTimeout(timer.current)}
            onMouseLeave={hide}
          >
            {content}
          </div>,
          document.body,
        )}
    </>
  );
};
