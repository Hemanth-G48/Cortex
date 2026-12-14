import { useMemo, useState } from 'react';
import {
  FlexRender,
  columnFilteringFeature,
  createFilteredRowModel,
  createSortedRowModel,
  filterFns,
  globalFilteringFeature,
  rowSortingFeature,
  sortFns,
  tableFeatures,
  useTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table';
import type { DatabaseRow } from '../../services/api/types/vault';
import { row_getVisibleCells } from '@tanstack/react-table/static-functions';

const features = tableFeatures({
  columnFilteringFeature,
  globalFilteringFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
  filterFns,
  sortFns,
});

const columns: ColumnDef<typeof features, DatabaseRow>[] = [
  { accessorKey: 'table', header: 'Table' },
  { accessorKey: 'id', header: 'ID' },
  { accessorKey: 'label', header: 'Label' },
  { accessorKey: 'status', header: 'Status' },
  { accessorKey: 'count', header: 'Count' },
];

/** Sortable, text-filterable table of vault database rows. */
export const DatabaseViewTable = ({ rows }: { rows: DatabaseRow[] }) => {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [globalFilter, setGlobalFilter] = useState('');

  const table = useTable({
    features,
    columns: useMemo(() => columns, []),
    data: rows,
    state: { sorting, globalFilter },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
  });

  return (
    <div>
      <input
        type="text"
        value={globalFilter}
        onChange={(e) => setGlobalFilter(e.target.value)}
        placeholder="Filter rows…"
        aria-label="Filter rows"
        style={{ marginBottom: 12, padding: '0.4rem 0.6rem' }}
      />
      <table className="data-table">
        <thead>
          {table.getHeaderGroups().map((hg) => (
            <tr key={hg.id}>
              {hg.headers.map((header) => (
                <th key={header.id}>
                  <button
                    type="button"
                    onClick={header.column.getToggleSortingHandler()}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', font: 'inherit' }}
                  >
                    <FlexRender header={header} />
                    {header.column.getIsSorted() === 'asc' ? ' ↑' : header.column.getIsSorted() === 'desc' ? ' ↓' : ''}
                  </button>
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <tr key={row.id}>
              {row_getVisibleCells(row).map((cell) => (
                <td key={cell.id}>
                  <FlexRender cell={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
