import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, FilterBar, Input, Select, Tabs } from '../../design/ui';
import { Plus } from '../../design/icons';
import { usePageActions } from '../../app/pageContext';
import { PageState } from '../../app/PageState';
import { localIso } from '../../utils/localDate';
import type { Mission } from '../../services/api';
import { PRIORITIES, useBoard, useMissions } from '../questcentre/qcData';
import { MissionCard } from './MissionCard';
import { MissionCreateForm } from './MissionCreateForm';
import '../questcentre/quest-centre.css';

type TabId = 'all' | 'in_progress' | 'not_started' | 'completed';
const TABS: { id: TabId; label: string; status?: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'in_progress', label: 'In progress', status: 'In progress' },
  { id: 'not_started', label: 'Not started', status: 'Not started' },
  { id: 'completed', label: 'Completed', status: 'Completed' },
];

const EMPTY_COPY: Record<TabId, string> = {
  all: 'No missions yet.',
  in_progress: 'No missions in progress.',
  not_started: 'No missions waiting to start.',
  completed: 'No completed missions yet.',
};

// The backend stores canonical statuses with either casing ("In Progress" in seeded/legacy rows,
// "Not started" from MissionCreateForm) and returns by_status keyed by the stored string. Compare
// case-insensitively so tabs, counts and the filter match both spellings.
const sameStatus = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The one mission list: status tabs with server counts, search, priority filter, create / edit dialog. */
export const MissionCenter = () => {
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<TabId>('all');
  const [search, setSearch] = useState('');
  const [priority, setPriority] = useState('');
  const [dialog, setDialog] = useState<{ mission: Mission | null } | null>(null);
  const today = localIso();
  const missions = useMissions();
  const board = useBoard();

  useEffect(() => {
    if (params.get('new') !== '1') return;
    setDialog({ mission: null });
    setParams((p) => { const next = new URLSearchParams(p); next.delete('new'); return next; }, { replace: true });
  }, [params, setParams]);

  const openNew = () => setDialog({ mission: null });
  usePageActions(<Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={openNew}>New mission</Button>);

  const all = missions.data ?? [];
  const byStatus = board.data?.missions?.by_status;
  const countFor = (t: (typeof TABS)[number]) =>
    t.status
      ? (byStatus
          ? Object.entries(byStatus).filter(([key]) => sameStatus(key, t.status as string)).reduce((n, [, v]) => n + v, 0)
          : all.filter((m) => sameStatus(m.status, t.status as string)).length)
      : board.data?.missions?.total ?? all.length;

  const shown = all.filter((m) => {
    const status = TABS.find((t) => t.id === tab)?.status;
    if (status && !sameStatus(m.status, status)) return false;
    if (priority && m.priority !== priority) return false;
    if (search && !m.title.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });
  const filtersActive = [priority, search].filter(Boolean).length;

  return (
    <div className="qc-page">
      <FilterBar
        label="Mission filters"
        search={<Input aria-label="Search missions" placeholder="Search missions" value={search} onChange={(e) => setSearch(e.target.value)} />}
        activeCount={filtersActive}
        onClear={() => { setSearch(''); setPriority(''); }}
      >
        <Select aria-label="Filter missions by priority" value={priority} onChange={(e) => setPriority(e.target.value)}>
          <option value="">All priorities</option>
          {PRIORITIES.map((p) => <option key={p}>{p}</option>)}
        </Select>
      </FilterBar>

      <PageState
        request={missions}
        what="missions"
        empty={{ title: 'No missions yet', description: 'A mission groups subtasks toward a bigger goal and awards XP when you finish it.', action: <Button variant="primary" onClick={openNew}>New mission</Button> }}
      >
        {() => (
          <div className="qc-col">
            <Tabs label="Mission views" value={tab} onChange={(next) => setTab(next as TabId)} items={TABS.map((t) => ({ id: t.id, label: t.label, count: countFor(t) }))} />
            {shown.length === 0 ? (
              <p className="qc-card qc-empty-filter qc-muted" role="status">{filtersActive > 0 ? 'No missions match these filters.' : EMPTY_COPY[tab]}</p>
            ) : (
              <ul className="qc-list" aria-label={`${TABS.find((t) => t.id === tab)?.label} missions`}>
                {shown.map((m) => <MissionCard key={m.id} mission={m} today={today} onEdit={(mission) => setDialog({ mission })} />)}
              </ul>
            )}
          </div>
        )}
      </PageState>

      {dialog && <MissionCreateForm editing={dialog.mission} onClose={() => setDialog(null)} />}
    </div>
  );
};
