import type { HTMLAttributes, ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronsUpDown } from '../icons';
import { cx } from './cx';
import { EmptyState, Skeleton } from './Feedback';

export type SortDirection = 'asc' | 'desc';
export interface SortState {
  columnId: string;
  direction: SortDirection;
}

export interface Column<T> {
  id: string;
  header: ReactNode;
  /** Plain-text header for the sort button's accessible name (defaults to `header` when it is a string). */
  headerLabel?: string;
  cell: (row: T) => ReactNode;
  sortable?: boolean;
  align?: 'start' | 'end' | 'center';
  width?: string;
  /** Numbers: right-aligned with tabular numerals. */
  numeric?: boolean;
}

export interface TableProps<T> {
  /** Accessible name of the table (rendered as a visually hidden caption). */
  caption: string;
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string | number;
  sort?: SortState | null;
  /** Sorting is done by the caller (server or client): the table only reports the request. */
  onSortChange?: (next: SortState) => void;
  loading?: boolean;
  /** Skeleton row count while loading. */
  loadingRows?: number;
  /** Shown when `rows` is empty and not loading. Defaults to a generic EmptyState. */
  empty?: ReactNode;
  /** Sticky header inside a scrollable wrapper (set a maxHeight). */
  stickyHeader?: boolean;
  maxHeight?: string | number;
  density?: 'compact' | 'comfortable';
  onRowClick?: (row: T) => void;
  /** Extra props for each row (draggable, drag handlers, data-*, className). Merged after the built-in ones. */
  rowProps?: (row: T) => HTMLAttributes<HTMLTableRowElement>;
  className?: string;
}

const nextDirection = (current: SortState | null | undefined, id: string): SortDirection =>
  current?.columnId === id && current.direction === 'asc' ? 'desc' : 'asc';

/**
 * Dense semantic table: sortable headers (aria-sort + a real button), sticky header, loading skeleton rows,
 * empty state. The scroll wrapper is keyboard-focusable and named so wide tables are usable without a mouse.
 */
export const Table = <T,>({
  caption,
  columns,
  rows,
  rowKey,
  sort,
  onSortChange,
  loading,
  loadingRows = 5,
  empty,
  stickyHeader,
  maxHeight,
  density = 'compact',
  onRowClick,
  rowProps,
  className,
}: TableProps<T>) => (
  <div
    className={cx('ds-table-wrap', className)}
    style={maxHeight ? { maxHeight } : undefined}
    tabIndex={0}
    role="region"
    aria-label={caption}
  >
    <table className={cx('ds-table', `ds-table-${density}`, stickyHeader && 'is-sticky')} aria-busy={loading || undefined}>
      <caption className="ds-sr-only">{caption}</caption>
      <thead>
        <tr>
          {columns.map((c) => {
            const active = sort?.columnId === c.id ? sort : null;
            const label = c.headerLabel ?? (typeof c.header === 'string' ? c.header : c.id);
            return (
              <th
                key={c.id}
                scope="col"
                style={c.width ? { width: c.width } : undefined}
                className={cx(c.numeric && 'is-numeric', c.align && `align-${c.align}`)}
                aria-sort={c.sortable ? (active ? (active.direction === 'asc' ? 'ascending' : 'descending') : 'none') : undefined}
              >
                {c.sortable && onSortChange ? (
                  <button
                    type="button"
                    className="ds-table-sort"
                    aria-label={`Sort by ${label}`}
                    onClick={() => onSortChange({ columnId: c.id, direction: nextDirection(sort, c.id) })}
                  >
                    <span>{c.header}</span>
                    {active ? active.direction === 'asc' ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" /> : <ChevronsUpDown size={12} aria-hidden="true" />}
                  </button>
                ) : (
                  c.header
                )}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {loading &&
          Array.from({ length: loadingRows }, (_, i) => (
            <tr key={`sk-${i}`} aria-hidden="true">
              {columns.map((c) => (
                <td key={c.id}>
                  <Skeleton width={i % 2 ? '55%' : '75%'} />
                </td>
              ))}
            </tr>
          ))}
        {!loading && rows.length === 0 && (
          <tr>
            <td colSpan={columns.length} className="ds-table-empty">
              {empty ?? <EmptyState compact title="No results" description="Nothing matches this view yet." />}
            </td>
          </tr>
        )}
        {!loading &&
          rows.map((row) => {
            const extra = rowProps?.(row);
            return (
            <tr
              key={rowKey(row)}
              {...extra}
              className={cx(onRowClick && 'is-clickable', extra?.className)}
              onClick={onRowClick ? () => onRowClick(row) : extra?.onClick}
            >
              {columns.map((c) => (
                <td key={c.id} className={cx(c.numeric && 'is-numeric ds-tabular', c.align && `align-${c.align}`)}>
                  {c.cell(row)}
                </td>
              ))}
            </tr>
            );
          })}
      </tbody>
    </table>
  </div>
);
