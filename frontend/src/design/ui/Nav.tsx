import { Fragment, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from '../icons';
import { TabsContext, useTabs } from './tabsContext';
import { cx } from './cx';

export interface TabItem {
  id: string;
  label: ReactNode;
  /** Optional count shown after the label (text, so it is read by screen readers). */
  count?: number;
  disabled?: boolean;
}

export interface TabsProps {
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  /** Accessible name of the tab list. */
  label: string;
  /** TabPanel children. Omit when the tabs only switch a route or filter. */
  children?: ReactNode;
  className?: string;
}

/**
 * Tabs with roving tabindex: ←/→ move and select, Home/End jump. Selection follows focus.
 * Use for switching views of the SAME object; use real links/Nav for changing pages.
 */
export const Tabs = ({ items, value, onChange, label, children, className }: TabsProps) => {
  const base = useId();
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const enabled = items.filter((i) => !i.disabled);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = enabled.findIndex((i) => i.id === value);
    let next: TabItem | undefined;
    if (e.key === 'ArrowRight') next = enabled[(idx + 1) % enabled.length];
    else if (e.key === 'ArrowLeft') next = enabled[(idx - 1 + enabled.length) % enabled.length];
    else if (e.key === 'Home') next = enabled[0];
    else if (e.key === 'End') next = enabled[enabled.length - 1];
    if (!next) return;
    e.preventDefault();
    onChange(next.id);
    refs.current.get(next.id)?.focus();
  };

  return (
    <TabsContext.Provider value={{ base, value }}>
      <div className={className}>
        <div role="tablist" aria-label={label} className="ds-tabs" onKeyDown={onKeyDown}>
          {items.map((t) => (
            <button
              key={t.id}
              ref={(el) => {
                if (el) refs.current.set(t.id, el);
                else refs.current.delete(t.id);
              }}
              type="button"
              role="tab"
              id={`${base}-tab-${t.id}`}
              aria-selected={t.id === value}
              aria-controls={`${base}-panel-${t.id}`}
              tabIndex={t.id === value ? 0 : -1}
              disabled={t.disabled}
              className={cx('ds-tab', t.id === value && 'is-active')}
              onClick={() => onChange(t.id)}
            >
              {t.label}
              {t.count !== undefined && <span className="ds-tab-count ds-tabular">{t.count}</span>}
            </button>
          ))}
        </div>
        {children}
      </div>
    </TabsContext.Provider>
  );
};

export const TabPanel = ({ id, children, className }: { id: string; children: ReactNode; className?: string }) => {
  const { base, value } = useTabs();
  if (id !== value) return null;
  return (
    <div role="tabpanel" id={`${base}-panel-${id}`} aria-labelledby={`${base}-tab-${id}`} tabIndex={0} className={cx('ds-tabpanel', className)}>
      {children}
    </div>
  );
};

export interface BreadcrumbItem {
  label: string;
  /** Router path. The last item (current page) has none. */
  to?: string;
}

export const Breadcrumb = ({ items, className }: { items: BreadcrumbItem[]; className?: string }) => (
  <nav aria-label="Breadcrumb" className={cx('ds-breadcrumb', className)}>
    <ol>
      {items.map((it, i) => {
        const last = i === items.length - 1;
        return (
          <Fragment key={`${it.label}-${i}`}>
            <li>
              {it.to && !last ? (
                <Link to={it.to}>{it.label}</Link>
              ) : (
                <span aria-current={last ? 'page' : undefined}>{it.label}</span>
              )}
            </li>
            {!last && (
              <li aria-hidden="true" className="ds-breadcrumb-sep">
                <ChevronRight size={12} aria-hidden="true" />
              </li>
            )}
          </Fragment>
        );
      })}
    </ol>
  </nav>
);

export interface PaginationProps {
  /** 1-based current page. */
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
  /** Optional "Showing 1–25 of 140" text for screen readers and sighted users. */
  summary?: string;
  className?: string;
}

/** Page window with ellipses: 1 … 4 5 [6] 7 8 … 20. */
const windowed = (page: number, count: number): (number | 'gap-l' | 'gap-r')[] => {
  if (count <= 7) return Array.from({ length: count }, (_, i) => i + 1);
  const pages = new Set([1, count, page - 1, page, page + 1]);
  const sorted = [...pages].filter((p) => p >= 1 && p <= count).sort((a, b) => a - b);
  const out: (number | 'gap-l' | 'gap-r')[] = [];
  sorted.forEach((p, i) => {
    if (i > 0 && p - sorted[i - 1] > 1) out.push(i === 1 ? 'gap-l' : 'gap-r');
    out.push(p);
  });
  return out;
};

export const Pagination = ({ page, pageCount, onPageChange, summary, className }: PaginationProps) => {
  if (pageCount <= 1 && !summary) return null;
  return (
    <nav aria-label="Pagination" className={cx('ds-pagination', className)}>
      {summary && <span className="ds-pagination-summary ds-tabular">{summary}</span>}
      {pageCount > 1 && (
        <ul>
          <li>
            <button type="button" className="ds-page-btn" aria-label="Previous page" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
              <ChevronLeft size={14} aria-hidden="true" />
            </button>
          </li>
          {windowed(page, pageCount).map((p) =>
            typeof p === 'number' ? (
              <li key={p}>
                <button
                  type="button"
                  className={cx('ds-page-btn', 'ds-tabular', p === page && 'is-current')}
                  aria-label={`Page ${p}`}
                  aria-current={p === page ? 'page' : undefined}
                  onClick={() => onPageChange(p)}
                >
                  {p}
                </button>
              </li>
            ) : (
              <li key={p} aria-hidden="true" className="ds-page-gap">
                …
              </li>
            ),
          )}
          <li>
            <button type="button" className="ds-page-btn" aria-label="Next page" disabled={page >= pageCount} onClick={() => onPageChange(page + 1)}>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </li>
        </ul>
      )}
    </nav>
  );
};
