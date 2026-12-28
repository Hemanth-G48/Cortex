import { useRef, useState, type FocusEvent, type KeyboardEvent, type ReactElement } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { HUBS, SECTIONS } from '../../app/nav';
import { activeHub } from '../../app/routeMeta';
import { ChevronDown } from '../../design/icons';
import { Tooltip } from '../../design/ui/Tooltip';
import { cx } from '../../design/ui/cx';
import { setSectionOpen, useSidebar } from '../../hooks/useSidebar';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { FALLBACK_ICON, HUB_ICONS } from './navIcons';
import './shell.css';

/** Below this width the sidebar is always the icon rail (the saved preference is left alone). */
export const RAIL_BREAKPOINT = '(max-width: 1100px)';

/** Icon-only rail: the label shows in a Tooltip to the right (hover and keyboard focus). */
const RailTip = ({ rail, label, children }: { rail: boolean; label: string; children: ReactElement<Record<string, unknown>> }) =>
  rail ? <Tooltip content={label} placement="right" delay={150}>{children}</Tooltip> : children;

/**
 * Primary navigation: 7 section groups, 20 hubs, one icon system. Collapsible to an icon rail (preference in
 * `cortex.sidebar`), foldable groups, `aria-current` on the active hub, roving focus (Up/Down/Home/End; the
 * active hub is the single Tab stop) and rail tooltips. Everything comes from `app/nav.ts`: no widgets, no requests.
 */
export function Sidebar() {
  const { pathname } = useLocation();
  const { collapsed, closed } = useSidebar();
  const narrow = useMediaQuery(RAIL_BREAKPOINT);
  const rail = collapsed || narrow;
  const current = activeHub(pathname);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState<string | null>(null);

  const sections = SECTIONS.map((s) => ({ ...s, hubs: s.hubs.flatMap((id) => HUBS.filter((h) => h.id === id)) }));
  const isOpen = (id: string) => rail || !closed.includes(id);

  // Focusable items in visual order: group heads (expanded mode only) and the links of open groups.
  const ids: string[] = [];
  for (const s of sections) {
    if (!rail) ids.push(`sec:${s.id}`);
    if (isOpen(s.id)) for (const h of s.hubs) ids.push(`hub:${h.id}`);
  }
  // The single Tab stop: the last focused item, else the active hub, else its group head, else the first item.
  const sectionOfCurrent = current && sections.find((s) => s.hubs.some((h) => h.id === current.hub.id))?.id;
  const stop = [cursor, current && `hub:${current.hub.id}`, sectionOfCurrent && `sec:${sectionOfCurrent}`].find((c): c is string => !!c && ids.includes(c)) ?? ids[0];

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const items = Array.from(scrollRef.current?.querySelectorAll<HTMLElement>('[data-nav-id]') ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    const last = items.length - 1;
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? last : e.key === 'ArrowDown' ? Math.min(at + 1, last) : Math.max(at - 1, 0);
    e.preventDefault();
    items[next]?.focus();
  };

  const onFocus = (e: FocusEvent<HTMLElement>) => {
    const id = (e.target as HTMLElement).dataset.navId;
    if (id) setCursor(id);
  };

  return (
    <nav
      className={cx('shell-sb', rail && 'is-rail')}
      aria-label="Primary"
      data-testid="sidebar"
      data-collapsed={rail ? 'true' : 'false'}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
    >
      <RailTip rail={rail} label="Cortex">
        <Link to="/" className="shell-sb-brand" aria-label="Cortex, go to Overview">
          <span className="shell-sb-mark" aria-hidden="true">C</span>
          <span className="shell-sb-name">Cortex</span>
        </Link>
      </RailTip>

      <div className="shell-sb-scroll" ref={scrollRef}>
        {sections.map((s) => {
          const open = isOpen(s.id);
          const listId = `shell-sb-list-${s.id}`;
          return (
            <div className="shell-sb-section" key={s.id}>
              {rail ? (
                <hr className="shell-sb-sep" />
              ) : (
                <button
                  type="button"
                  className="shell-sb-head"
                  aria-expanded={open}
                  aria-controls={listId}
                  data-nav-id={`sec:${s.id}`}
                  tabIndex={stop === `sec:${s.id}` ? 0 : -1}
                  onClick={() => setSectionOpen(s.id, !open)}
                >
                  <span>{s.label}</span>
                  <ChevronDown size={12} aria-hidden="true" className="shell-sb-chevron" />
                </button>
              )}
              {open && (
                <ul id={listId} className="shell-sb-list" aria-label={rail ? s.label : undefined}>
                  {s.hubs.map((h) => {
                    const Icon = HUB_ICONS[h.id] ?? FALLBACK_ICON;
                    const here = current?.hub.id === h.id;
                    return (
                      <li key={h.id}>
                        <RailTip rail={rail} label={h.label}>
                        <Link
                          to={h.path}
                          className={cx('shell-sb-link', here && 'is-active')}
                          aria-current={here ? (current?.exact ? 'page' : 'true') : undefined}
                          data-nav-id={`hub:${h.id}`}
                          tabIndex={stop === `hub:${h.id}` ? 0 : -1}
                        >
                          <Icon size={16} aria-hidden="true" className="shell-sb-icon" />
                          <span className={rail ? 'ds-sr-only' : 'shell-sb-label'}>{h.label}</span>
                        </Link>
                        </RailTip>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </nav>
  );
}
