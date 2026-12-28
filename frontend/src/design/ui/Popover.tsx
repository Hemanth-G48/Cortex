import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useAnchoredPosition, type Placement } from './floating';
import { cx } from './cx';

/** Props the trigger element must spread: `<Button {...triggerProps}>Filter</Button>`. */
export interface TriggerProps {
  ref: RefObject<HTMLButtonElement | null>;
  onClick: () => void;
  'aria-haspopup': 'dialog' | 'menu';
  'aria-expanded': boolean;
  'aria-controls'?: string;
}

/** Shared open/close behaviour: outside click and Escape close, and focus returns to the trigger. */
const useDisclosure = (haspopup: 'dialog' | 'menu') => {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = (returnFocus = true) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const triggerProps: TriggerProps = {
    ref: triggerRef,
    onClick: () => setOpen((o) => !o),
    'aria-haspopup': haspopup,
    'aria-expanded': open,
    'aria-controls': open ? id : undefined,
  };
  return { open, close, id, triggerRef, panelRef, triggerProps };
};

export interface PopoverProps {
  /** Render the trigger and spread `triggerProps` on a button. */
  trigger: (props: TriggerProps) => ReactNode;
  /** Accessible name of the panel. */
  label: string;
  placement?: Placement;
  /** Panel content; call `close()` to dismiss from inside. */
  children: ReactNode | ((api: { close: () => void }) => ReactNode);
  className?: string;
}

/** Non-modal panel anchored to its trigger (filters, quick edit, date range). Escape returns focus to the trigger. */
export const Popover = ({ trigger, label, placement = 'bottom-start', children, className }: PopoverProps) => {
  const { open, close, id, triggerRef, panelRef, triggerProps } = useDisclosure('dialog');
  const pos = useAnchoredPosition(triggerRef, panelRef, open, placement);

  useLayoutEffect(() => {
    if (!open) return;
    const el = panelRef.current;
    (el?.querySelector<HTMLElement>('input, select, textarea, button, [href], [tabindex]:not([tabindex="-1"])') ?? el)?.focus();
  }, [open, panelRef]);

  return (
    <>
      {trigger(triggerProps)}
      {open &&
        createPortal(
          <div
            ref={panelRef}
            id={id}
            role="dialog"
            aria-label={label}
            tabIndex={-1}
            className={cx('ds-popover', className)}
            style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                close();
              }
            }}
          >
            {typeof children === 'function' ? children({ close }) : children}
          </div>,
          document.body,
        )}
    </>
  );
};

export interface MenuItemDef {
  id: string;
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  /** Destructive item: danger colour AND the caller should confirm. */
  danger?: boolean;
}

export interface MenuProps {
  trigger: (props: TriggerProps) => ReactNode;
  /** Accessible name of the menu. */
  label: string;
  items: MenuItemDef[];
  placement?: Placement;
}

/**
 * Action menu (role=menu). ↑/↓/Home/End move, type a letter to jump, Enter/Space select,
 * Escape closes and returns focus, Tab closes. Items are actions, not navigation.
 */
export const Menu = ({ trigger, label, items, placement = 'bottom-start' }: MenuProps) => {
  const { open, close, id, triggerRef, panelRef, triggerProps } = useDisclosure('menu');
  const pos = useAnchoredPosition(triggerRef, panelRef, open, placement);

  const buttons = () => Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);

  useLayoutEffect(() => {
    if (open) panelRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }, [open, panelRef]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const list = buttons();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    let next: HTMLButtonElement | undefined;
    if (e.key === 'ArrowDown') next = list[(i + 1) % list.length];
    else if (e.key === 'ArrowUp') next = list[(i - 1 + list.length) % list.length];
    else if (e.key === 'Home') next = list[0];
    else if (e.key === 'End') next = list[list.length - 1];
    else if (e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      close();
      return;
    } else if (e.key === 'Tab') {
      close(false);
      return;
    } else if (e.key.length === 1 && /\S/.test(e.key)) {
      const ch = e.key.toLowerCase();
      next = [...list.slice(i + 1), ...list.slice(0, i + 1)].find((b) => b.textContent?.trim().toLowerCase().startsWith(ch));
    }
    if (next) {
      e.preventDefault();
      next.focus();
    }
  };

  return (
    <>
      {trigger(triggerProps)}
      {open &&
        createPortal(
          <div
            ref={panelRef}
            id={id}
            role="menu"
            aria-label={label}
            className="ds-menu"
            style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999 }}
            onKeyDown={onKeyDown}
          >
            {items.map((it) => (
              <button
                key={it.id}
                type="button"
                role="menuitem"
                disabled={it.disabled}
                tabIndex={-1}
                className={cx('ds-menu-item', it.danger && 'is-danger')}
                onClick={() => {
                  close();
                  it.onSelect();
                }}
              >
                {it.icon && <span className="ds-menu-icon" aria-hidden="true">{it.icon}</span>}
                {it.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
};
