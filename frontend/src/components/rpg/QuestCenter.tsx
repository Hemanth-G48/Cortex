import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, FilterBar, Input, Select, StatCard, Tabs } from '../../design/ui';
import { Plus } from '../../design/icons';
import { usePageActions } from '../../app/pageContext';
import { PageState } from '../../app/PageState';
import { localIso } from '../../utils/localDate';
import type { Quest } from '../../services/api';
import { PRIORITIES, QUEST_CATEGORIES, useBoard, useQuests } from '../questcentre/qcData';
import { QuestCard } from './QuestCard';
import { QuestCreateForm } from './QuestCreateForm';
import '../questcentre/quest-centre.css';

type TabId = 'inbox' | 'today' | 'in_progress' | 'overdue' | 'completed';
const TABS: { id: TabId; label: string }[] = [
  { id: 'inbox', label: 'Inbox' },
  { id: 'today', label: 'Today' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'completed', label: 'Completed' },
];

const EMPTY_COPY: Record<TabId, string> = {
  inbox: 'No quests in your inbox.',
  today: 'No quests due today.',
  in_progress: 'No quests in progress.',
  overdue: 'Nothing overdue.',
  completed: 'No completed quests yet.',
};

export function filterQuests(quests: Quest[], tab: TabId, today: string): Quest[] {
  switch (tab) {
    case 'inbox': return quests.filter((q) => q.status === 'Not started' && (!q.due_date || q.due_date > today));
    case 'today': return quests.filter((q) => q.due_date === today && q.status !== 'Completed');
    case 'in_progress': return quests.filter((q) => q.status === 'In progress');
    case 'overdue': return quests.filter((q) => q.status !== 'Completed' && q.due_date != null && q.due_date < today);
    case 'completed': return quests.filter((q) => q.status === 'Completed');
  }
}

/** The one quest list: stat tiles, status tabs, search and filters, create / edit dialog. */
export const QuestCenter = () => {
  const [params, setParams] = useSearchParams();
  const category = params.get('category') ?? '';
  const [picked, setPicked] = useState<TabId | null>(null);
  const [search, setSearch] = useState('');
  const [priority, setPriority] = useState('');
  const [dialog, setDialog] = useState<{ quest: Quest | null } | null>(null);
  const today = localIso();

  const quests = useQuests();
  const board = useBoard();

  const setCategory = (value: string) =>
    setParams((p) => { const next = new URLSearchParams(p); if (value) next.set('category', value); else next.delete('category'); return next; }, { replace: true });

  // `?new=1` (from the overview's quick actions) opens the create dialog once.
  useEffect(() => {
    if (params.get('new') !== '1') return;
    setDialog({ quest: null });
    setParams((p) => { const next = new URLSearchParams(p); next.delete('new'); return next; }, { replace: true });
  }, [params, setParams]);

  const openNew = () => setDialog({ quest: null });
  usePageActions(<Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={openNew}>New quest</Button>);

  const scoped = useMemo(() => (quests.data ?? []).filter((q) => {
    if (category && q.category !== category) return false;
    if (priority && q.priority !== priority) return false;
    if (search && !q.title.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  }), [quests.data, category, priority, search]);

  const all = quests.data ?? [];
  const local = { open: all.filter((q) => q.status !== 'Completed').length, completed: all.filter((q) => q.status === 'Completed').length, xp: all.filter((q) => q.status === 'Completed').reduce((s, q) => s + q.xp_reward, 0) };
  const b = board.data; // optional; partial boards are tolerated
  // The board is account-wide; without it the tiles only count the loaded list.
  const scope = b || !category ? 'all categories' : category;
  const activeCount = b?.quests ? b.quests.open : local.open;
  const completedCount = b?.quests ? b.quests.completed : local.completed;
  const earnedXp = b?.characters ? Math.max(b.characters.total_xp, local.xp) : local.xp;
  const filtersActive = [category, priority, search].filter(Boolean).length;
  // Until the user picks a tab, land on the first one that has quests (not an empty Inbox next to "In progress 2").
  const tab: TabId = picked ?? TABS.find((t) => filterQuests(scoped, t.id, today).length > 0)?.id ?? 'inbox';
  const items = filterQuests(scoped, tab, today);

  return (
    <div className="qc-page">
      <div className="qc-stats">
        <StatCard label={`Active Quests · ${scope}`} value={activeCount} />
        <StatCard label={`Completed · ${scope}`} value={completedCount} />
        <StatCard label={`Total XP Earned · ${scope}`} value={earnedXp} />
      </div>

      <FilterBar
        label="Quest filters"
        search={<Input aria-label="Search quests" placeholder="Search quests" value={search} onChange={(e) => setSearch(e.target.value)} />}
        activeCount={filtersActive}
        onClear={() => { setSearch(''); setPriority(''); setCategory(''); }}
      >
        <Select aria-label="Filter quests by category" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {QUEST_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
        </Select>
        <Select aria-label="Filter quests by priority" value={priority} onChange={(e) => setPriority(e.target.value)}>
          <option value="">All priorities</option>
          {PRIORITIES.map((p) => <option key={p}>{p}</option>)}
        </Select>
      </FilterBar>

      <PageState
        request={quests}
        what="quests"
        empty={{ title: 'No quests yet', description: 'Create your first quest to start earning XP.', action: <Button variant="primary" onClick={openNew}>New quest</Button> }}
      >
        {() => (
          <div className="qc-col">
            <Tabs
              label="Quest views"
              value={tab}
              onChange={(next) => setPicked(next as TabId)}
              items={TABS.map((t) => ({ id: t.id, label: t.label, count: filterQuests(scoped, t.id, today).length }))}
            />
            {items.length === 0 ? (
              <p className="qc-card qc-empty-filter qc-muted" role="status">
                {filtersActive > 0 ? 'No quests match these filters.' : EMPTY_COPY[tab]}
              </p>
            ) : (
              <ul className="qc-list" aria-label={`${TABS.find((t) => t.id === tab)?.label} quests`}>
                {items.map((q) => <QuestCard key={q.id} quest={q} today={today} onEdit={(quest) => setDialog({ quest })} />)}
              </ul>
            )}
          </div>
        )}
      </PageState>

      {dialog && <QuestCreateForm editing={dialog.quest} onClose={() => setDialog(null)} />}
    </div>
  );
};
