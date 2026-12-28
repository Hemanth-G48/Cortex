import { useState } from 'react';
import { Badge, Button, IconButton, SectionHeader, Skeleton, StatCard, useConfirm } from '../design/ui';
import { Minus, Plus, Trash2 } from '../design/icons';
import { PageState } from '../app/PageState';
import { usePageActions } from '../app/pageContext';
import { useMutation } from '../data/useMutation';
import { endpoints } from '../services/api';
import type { LifeArea } from '../services/api';
import { LifeAreaDialog } from '../components/lifeplanner/LifeAreaDialog';
import { useLifeAreas } from '../components/lifeplanner/lifeData';
import '../components/lifeplanner/life.css';

const LIFE_AREA_KEYS = [['life-areas'], ['life-planner']];

const AreasSkeleton = () => (
  <div className="lf-page" aria-busy="true">
    <div className="lf-stats">{[0, 1, 2].map((i) => <Skeleton key={i} height="4.5rem" />)}</div>
    <div className="lf-area-grid">{[0, 1, 2].map((i) => <Skeleton key={i} height="9rem" />)}</div>
  </div>
);

/** Life areas tab of the Life hub: satisfaction per area, a goal each, add / edit / delete. */
export const LifeAreas = () => {
  const areas = useLifeAreas();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<LifeArea | 'new' | null>(null);

  usePageActions(<Button variant="primary" leadingIcon={<Plus size={16} />} onClick={() => setEditing('new')}>New life area</Button>);

  // One idempotent record, rolled back if the server refuses (FRONTEND_ARCHITECTURE 6.5): safe to show at once.
  const setScore = useMutation(({ area, score }: { area: LifeArea; score: number }) => endpoints.lifeAreas.update(area.id, { satisfaction_score: score }), {
    invalidate: LIFE_AREA_KEYS,
    optimistic: {
      key: ['life-areas'],
      update: (prev: LifeArea[], { area, score }: { area: LifeArea; score: number }) => prev.map((a) => (a.id === area.id ? { ...a, satisfaction_score: score } : a)),
    },
    error: "Couldn't update the life area",
  });
  const remove = useMutation((a: LifeArea) => endpoints.lifeAreas.delete(a.id), {
    invalidate: LIFE_AREA_KEYS,
    success: (_r, a) => `Deleted “${a.name}”`,
    error: "Couldn't delete the life area",
  });

  const askDelete = async (a: LifeArea) => {
    const ok = await confirm({
      title: `Delete “${a.name}”?`,
      message: 'This life area is removed from your wheel of life. This cannot be undone.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (ok) void remove.mutate(a);
  };

  return (
    <div className="lf-page">
      <PageState
        request={areas}
        what="life areas"
        skeleton={<AreasSkeleton />}
        empty={{
          title: 'No life areas yet',
          description: 'Track the areas of your life that matter most.',
          action: <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={() => setEditing('new')}>New life area</Button>,
        }}
      >
        {(list) => {
          const avg = Math.round((list.reduce((s, a) => s + a.satisfaction_score, 0) / list.length) * 10) / 10;
          const lowest = [...list].sort((a, b) => a.satisfaction_score - b.satisfaction_score)[0];
          return (
            <>
              <div className="lf-stats">
                <StatCard label="Areas tracked" value={list.length} />
                <StatCard label="Average satisfaction" value={`${avg}/10`} />
                <StatCard label="Needs attention" value={lowest.name} hint={`Satisfaction ${lowest.satisfaction_score}/10`} />
              </div>
              <section aria-label="Life areas">
                <SectionHeader title="Your life areas" level={2} />
                <ul className="lf-area-grid">
                  {list.map((a) => (
                    <li key={a.id} className="lf-panel lf-area">
                      <div className="lf-area-head">
                        <h3 className="ds-title-card">{a.name}</h3>
                        {a.status === 'Completed' && <Badge tone="success">Completed</Badge>}
                        <div className="lf-area-actions">
                          <Button size="sm" variant="ghost" aria-label={`Edit ${a.name}`} onClick={() => setEditing(a)}>Edit</Button>
                          <IconButton size="sm" aria-label={`Delete ${a.name}`} onClick={() => void askDelete(a)}><Trash2 size={14} /></IconButton>
                        </div>
                      </div>
                      <div className="lf-score">
                        <p className="lf-score-text">Satisfaction: {a.satisfaction_score}/10</p>
                        {/* Decorative: the score is already stated in the text line above. */}
                        <div className="lf-dots" aria-hidden="true">
                          {Array.from({ length: 10 }, (_, i) => <span key={i} className={`lf-dot${i < a.satisfaction_score ? ' is-on' : ''}`}>●</span>)}
                        </div>
                        <div className="lf-score-step">
                          <IconButton size="sm" variant="secondary" aria-label={`Lower satisfaction for ${a.name}`} disabled={a.satisfaction_score <= 1} onClick={() => void setScore.mutate({ area: a, score: a.satisfaction_score - 1 })}><Minus size={14} /></IconButton>
                          <IconButton size="sm" variant="secondary" aria-label={`Raise satisfaction for ${a.name}`} disabled={a.satisfaction_score >= 10} onClick={() => void setScore.mutate({ area: a, score: a.satisfaction_score + 1 })}><Plus size={14} /></IconButton>
                        </div>
                      </div>
                      {a.goal && (
                        <div className="lf-goal-line">
                          <p className="ds-eyebrow">Goal</p>
                          <p className="lf-body">{a.goal}</p>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            </>
          );
        }}
      </PageState>
      {editing && <LifeAreaDialog area={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
};
