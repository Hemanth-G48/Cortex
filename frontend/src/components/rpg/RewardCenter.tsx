import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button, FilterBar, Select, StatCard, Tabs } from '../../design/ui';
import { Plus } from '../../design/icons';
import { usePageActions } from '../../app/pageContext';
import { PageState } from '../../app/PageState';
import type { Reward } from '../../services/api';
import { REWARD_CATEGORIES, useBoard, useCharacter, useOwnerId, useRewardsAvailable, useRewardsClaimed } from '../questcentre/qcData';
import { RewardCard } from './RewardCard';
import { RewardCreateForm } from './RewardCreateForm';
import '../questcentre/quest-centre.css';

type TabId = 'available' | 'claimed';

/** Rewards you can spend XP on, and the ones already claimed. */
export const RewardCenter = () => {
  const [params, setParams] = useSearchParams();
  const ownerId = useOwnerId();
  const [tab, setTab] = useState<TabId>('available');
  const [sort, setSort] = useState('');
  const [category, setCategory] = useState('');
  const [dialog, setDialog] = useState<{ reward: Reward | null } | null>(null);

  const available = useRewardsAvailable();
  const claimed = useRewardsClaimed();
  const character = useCharacter(ownerId);
  const board = useBoard();
  const request = tab === 'available' ? available : claimed;
  // The wallet balance: the character's XP. Unknown (request failed) means the server decides on claim.
  const balance = character.data?.xp ?? board.data?.characters?.total_xp ?? null;

  useEffect(() => {
    if (params.get('new') !== '1') return;
    setDialog({ reward: null });
    setParams((p) => { const next = new URLSearchParams(p); next.delete('new'); return next; }, { replace: true });
  }, [params, setParams]);

  const openNew = () => setDialog({ reward: null });
  usePageActions(<Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={openNew}>New reward</Button>);

  // Offer the standard categories plus any already in use (the seed data has "Lifestyle").
  const categories = [...new Set([...REWARD_CATEGORIES, ...[...(available.data ?? []), ...(claimed.data ?? [])].map((r) => r.category).filter((c): c is string => !!c)])];
  const filtersActive = [sort, category].filter(Boolean).length;
  const list = (rewards: Reward[]) => {
    const f = category ? rewards.filter((r) => r.category === category) : rewards;
    return sort === 'cost-asc' ? [...f].sort((a, b) => a.xp_cost - b.xp_cost) : sort === 'cost-desc' ? [...f].sort((a, b) => b.xp_cost - a.xp_cost) : f;
  };

  return (
    <div className="qc-page">
      <div className="qc-stats">
        <StatCard label="XP balance" value={balance ?? '—'} hint={balance == null ? 'Unavailable right now' : undefined} />
        <StatCard label="Available" value={available.data?.length ?? '—'} />
        <StatCard label="Claimed" value={claimed.data?.length ?? '—'} />
      </div>

      <FilterBar
        label="Reward filters"
        activeCount={filtersActive}
        onClear={() => { setSort(''); setCategory(''); }}
      >
        <Select aria-label="Sort rewards" value={sort} onChange={(e) => setSort(e.target.value)}>
          <option value="">Default order</option>
          <option value="cost-asc">Cost: low to high</option>
          <option value="cost-desc">Cost: high to low</option>
        </Select>
        <Select aria-label="Filter rewards by category" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">All categories</option>
          {categories.map((c) => <option key={c}>{c}</option>)}
        </Select>
      </FilterBar>

      <Tabs
        label="Reward views"
        value={tab}
        onChange={(next) => setTab(next as TabId)}
        items={[
          { id: 'available', label: 'Available', count: available.data?.length },
          { id: 'claimed', label: 'Claimed', count: claimed.data?.length },
        ]}
      />

      <PageState
        request={request}
        what={tab === 'available' ? 'available rewards' : 'claimed rewards'}
        empty={tab === 'available'
          ? { title: 'No rewards available right now.', description: 'Add something to look forward to and earn it with XP.', action: <Button variant="primary" onClick={openNew}>New reward</Button> }
          : { title: 'No claimed rewards yet.', description: 'Rewards you claim with XP show up here.' }}
      >
        {(rewards) => {
          const shown = list(rewards);
          return shown.length === 0 ? (
            <p className="qc-card qc-empty-filter qc-muted" role="status">No rewards match these filters.</p>
          ) : (
            <ul className="qc-list" aria-label={tab === 'available' ? 'Available rewards' : 'Claimed rewards'}>
              {shown.map((r) => <RewardCard key={r.id} reward={r} balance={balance} onEdit={(reward) => setDialog({ reward })} />)}
            </ul>
          );
        }}
      </PageState>

      {dialog && <RewardCreateForm editing={dialog.reward} onClose={() => setDialog(null)} />}
    </div>
  );
};
