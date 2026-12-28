import { Button, Badge, Table, type Column } from '../../design/ui';
import type { Institution } from '../../services/api';
import { StatusBadge } from './StatusBadge';

interface InstitutionTableProps {
  institutions: Institution[];
  onToggle: (institution: Institution) => void;
  /** Id of the institution whose status change is in flight. */
  busyId?: number | null;
}

/** Admin table of all institutions with approve/deactivate toggles. */
export const InstitutionTable = ({ institutions, onToggle, busyId = null }: InstitutionTableProps) => {
  const columns: Column<Institution>[] = [
    {
      id: 'name',
      header: 'Institution',
      cell: (i) => (
        <div className="st-cell-main">
          <span className="st-cell-title">{i.name}</span>
          {i.description && <span className="st-muted">{i.description}</span>}
        </div>
      ),
    },
    { id: 'short', header: 'Short', width: '8rem', cell: (i) => <Badge tone="info" icon={false}>{i.short_name}</Badge> },
    { id: 'status', header: 'Status', width: '9rem', cell: (i) => <StatusBadge active={i.is_active} /> },
    {
      id: 'action',
      header: <span className="ds-sr-only">Action</span>,
      headerLabel: 'Action',
      align: 'end',
      width: '9rem',
      cell: (i) => (
        <Button size="sm" variant="ghost" loading={busyId === i.id} aria-label={`${i.is_active ? 'Deactivate' : 'Approve'} ${i.name}`} onClick={() => onToggle(i)}>
          {i.is_active ? 'Deactivate' : 'Approve'}
        </Button>
      ),
    },
  ];
  return <Table caption="Institutions" columns={columns} rows={institutions} rowKey={(i) => i.id} density="comfortable" />;
};
