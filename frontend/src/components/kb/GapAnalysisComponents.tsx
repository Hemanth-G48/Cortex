import { useId } from 'react';
import { Badge, Button, type Tone } from '../../design/ui';
import { ChevronDown, ChevronRight } from '../../design/icons';
import type { GapHistorySnapshot, GapItem, GapPathItem, GapPathPhase } from '../../services/api';
import { formatTime, plural } from '../insights/helpers';
import '../insights/insights.css';

const levelTone = (level: string): Tone => {
  switch (level) {
    case 'Mastered': return 'success';
    case 'Strong': return 'info';
    case 'Familiar':
    case 'Weak': return 'warning';
    case 'Not Found':
    case 'Prerequisite Missing': return 'danger';
    default: return 'neutral';
  }
};

/** The evidence level in words (never colour alone). */
export const LevelBadge = ({ level }: { level: string }) => <Badge tone={levelTone(level)}>{level}</Badge>;

export const PriorityBadge = ({ priority }: { priority?: string | null }) => {
  if (!priority) return null;
  return <Badge tone={priority === 'High' ? 'danger' : priority === 'Medium' ? 'warning' : 'neutral'} variant="outline" icon={false}>{priority} priority</Badge>;
};

/**
 * One gap: why, prerequisites, learn, practice, next, resources. Expandable through a real button; leave
 * `onToggle` out for a card that is always open (no dead control).
 */
export const GapCard = ({
  gap,
  open,
  onToggle,
  onOpenDoc,
  onCreateNote,
  noteBusy,
}: {
  gap: GapItem;
  open: boolean;
  onToggle?: () => void;
  onOpenDoc: (id: number) => void;
  onCreateNote?: (gap: GapItem) => void;
  noteBusy?: boolean;
}) => {
  const bodyId = useId();
  const sources = gap.sources ?? [];
  const head = (
    <>
      {onToggle && (open ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />)}
      <span className="ig-gap-name">{gap.name}</span>
      <LevelBadge level={gap.level} />
      <PriorityBadge priority={gap.priority} />
      {sources.length > 0 && <Badge tone="neutral" icon={false}>{plural(sources.length, 'source')}</Badge>}
    </>
  );
  return (
    <div className={`ig-gap${open ? ' is-open' : ''}`}>
      {onToggle ? (
        <button type="button" className="ig-gap-head" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>{head}</button>
      ) : (
        <div className="ig-gap-head is-static">{head}</div>
      )}
      {open && (
        <div className="ig-gap-body" id={bodyId}>
          {gap.why && <p className="ig-gap-why">{gap.why}</p>}
          {(gap.prerequisites ?? []).length > 0 && (
            <div className="ig-field">
              <span className="ig-field-label">Prerequisites</span>
              <ul className="ig-chips">
                {(gap.prerequisites ?? []).map((p) => (
                  <li key={p.name} className="ig-chip" title={`${p.level}${p.known ? ' — you have evidence' : ' — missing'}`}>
                    {p.name} <span className="ig-chip-state">{p.known ? '(known)' : '(missing)'}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {(gap.learn ?? []).length > 0 && (
            <div className="ig-field">
              <span className="ig-field-label">Learn</span>
              <ol className="ig-steps">{(gap.learn ?? []).map((s, i) => <li key={i}>{s}</li>)}</ol>
            </div>
          )}
          {(gap.practice ?? []).length > 0 && (
            <div className="ig-field">
              <span className="ig-field-label">Practice</span>
              <ul className="ig-steps">{(gap.practice ?? []).map((s, i) => <li key={i}>{s}</li>)}</ul>
            </div>
          )}
          {gap.next && (
            <div className="ig-field">
              <span className="ig-field-label">After this</span>
              <span className="ig-chip">{gap.next}</span>
            </div>
          )}
          {(gap.related_known ?? []).length > 0 && (
            <div className="ig-field">
              <span className="ig-field-label">Connects to what you know</span>
              <ul className="ig-chips">
                {(gap.related_known ?? []).map((n) => <li key={n} className="ig-chip">{n}</li>)}
              </ul>
            </div>
          )}
          <div className="ig-field">
            <span className="ig-field-label">Second Brain resources</span>
            {sources.length > 0 ? (
              <div className="ig-row">
                {sources.map((s) => (
                  <Button key={s.document_id} size="sm" variant="ghost" onClick={() => onOpenDoc(s.document_id)}>{s.title}</Button>
                ))}
              </div>
            ) : (
              <span className="ig-small ig-muted">No suitable Second Brain resource found — add a note or study material for this topic.</span>
            )}
          </div>
          {onCreateNote && (
            <div className="ig-row">
              <Button size="sm" variant="primary" loading={noteBusy} onClick={() => onCreateNote(gap)} title="Draft a ready-to-edit capture note for this gap">
                {noteBusy ? 'Drafting…' : 'Create note for this gap'}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/**
 * Learning path with per-item Second Brain document links.
 *
 * Each path item is a real gap: its `sources` are the actual documents that
 * mention the concept, so every item deep-links into the vault. The optional
 * "Draft note" button drafts a capture note for the same gap.
 */
export const GapPathPhaseView = ({
  phases,
  onOpenDoc,
  onCreateNote,
  noteBusy,
}: {
  phases: GapPathPhase[];
  onOpenDoc: (id: number) => void;
  onCreateNote?: (item: GapPathItem) => void;
  noteBusy?: string | null;
}) => (
  <ol className="ig-path">
    {phases.map((phase) => (
      <li key={phase.phase} className="ig-phase">
        <h4 className="ig-phase-title">{phase.title}</h4>
        <ol className="ig-phase-items">
          {(phase.items ?? []).map((item, i) => {
            const sources = item.sources ?? [];
            return (
              <li key={item.name} className="ig-phase-item">
                <span className="ig-phase-num ig-num" aria-hidden="true">{i + 1}</span>
                <span className="ig-phase-name" title={item.level}>{item.name}</span>
                <span className="ig-phase-actions">
                  {sources.map((s) => (
                    <Button key={s.document_id} size="sm" variant="ghost" onClick={() => onOpenDoc(s.document_id)} title={`Open “${s.title}” in Second Brain`}>
                      {s.title}
                    </Button>
                  ))}
                  {onCreateNote && (
                    <Button size="sm" loading={noteBusy === item.name} onClick={() => onCreateNote(item)} title="Draft a ready-to-edit capture note for this gap">
                      {noteBusy === item.name ? 'Drafting…' : 'Draft note'}
                    </Button>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      </li>
    ))}
  </ol>
);

/**
 * Gap Analysis history — a timeline of a scope's analyses over time.
 *
 * Snapshots come from the backend's compact log (``GapHistorySnapshot``). Each
 * entry shows when it ran, the gap/strength counts, and — compared against the
 * previous snapshot — the deltas: new gaps, resolved gaps, improved concepts
 * and regressed concepts. Rendered oldest → newest so you can watch the
 * subject's gaps shrink as you study.
 */
const LEVEL_RANK: Record<string, number> = {
  'Prerequisite Missing': 0,
  'Not Found': 1,
  Weak: 2,
  Familiar: 3,
  Strong: 4,
  Mastered: 5,
};

const levelRank = (level?: string | null) => LEVEL_RANK[level ?? ''] ?? -1;

export const GapHistoryView = ({ snapshots, title }: { snapshots: GapHistorySnapshot[]; title?: string }) => {
  if (snapshots.length === 0) {
    return (
      <div className="ig-history" data-testid="gap-history-view">
        {title && <h4 className="ig-phase-title">{title}</h4>}
        <p className="ig-small ig-muted">
          No past analyses recorded yet — run Gap Analysis at least twice to see how this scope's gaps change over time.
        </p>
      </div>
    );
  }

  return (
    <div className="ig-history" data-testid="gap-history-view">
      {title && <h4 className="ig-phase-title">{title}</h4>}
      <ol className="ig-timeline">
        {snapshots.map((snap, i) => {
          const prev = i > 0 ? snapshots[i - 1] : null;
          const gaps = snap.gaps ?? [];
          const prevNames = new Set((prev?.gaps ?? []).map((g) => g.name));
          const curNames = new Set(gaps.map((g) => g.name));
          const newGaps = gaps.filter((g) => !prevNames.has(g.name));
          const resolved = (prev?.gaps ?? []).filter((g) => !curNames.has(g.name));
          const improved = prev
            ? gaps.filter((g) => {
                const p = (prev.gaps ?? []).find((pg) => pg.name === g.name);
                return p && levelRank(g.level) > levelRank(p.level);
              })
            : [];
          const curLevels = new Map(gaps.map((g) => [g.name, g]));
          const regressed = prev
            ? (prev.gaps ?? []).filter((p) => {
                const c = curLevels.get(p.name);
                return c && levelRank(c.level) < levelRank(p.level);
              })
            : [];
          const changed = i > 0 && (newGaps.length > 0 || resolved.length > 0 || improved.length > 0 || regressed.length > 0);
          return (
            <li key={snap.analyzed_at ?? i} className="ig-timeline-entry">
              <div className="ig-row">
                <strong className="ig-small">{formatTime(snap.analyzed_at)}</strong>
                <Badge tone="neutral" icon={false}>{plural(snap.gap_count, 'gap')}</Badge>
                <Badge tone="info" icon={false}>{plural(snap.strength_count, 'strength')}</Badge>
                {snap.coverage && <span className="ig-small ig-muted">coverage {Math.round(snap.coverage.percent)}%</span>}
                {snap.document_count != null && <span className="ig-small ig-muted">{plural(snap.document_count, 'doc')}</span>}
                {snap.next && <span className="ig-small ig-muted">next: {snap.next}</span>}
              </div>
              {changed && (
                <div className="ig-row">
                  {newGaps.length > 0 && <span title="Gaps that appeared in this analysis"><Badge tone="danger">{`+${newGaps.length} new`}</Badge></span>}
                  {resolved.length > 0 && <span title="Gaps no longer reported in this analysis"><Badge tone="success">{`${resolved.length} resolved`}</Badge></span>}
                  {improved.length > 0 && <span title="Concepts whose evidence level improved"><Badge tone="info">{`${improved.length} improved`}</Badge></span>}
                  {regressed.length > 0 && <span title="Concepts whose evidence level weakened"><Badge tone="warning">{`${regressed.length} regressed`}</Badge></span>}
                </div>
              )}
              {gaps.length > 0 && (
                <ul className="ig-chips">
                  {gaps.slice(0, 12).map((g) => (
                    <li key={g.name} className="ig-chip" title={g.priority ? `Priority: ${g.priority}` : undefined}>
                      {g.name} <LevelBadge level={g.level ?? 'Not Found'} />
                    </li>
                  ))}
                  {gaps.length > 12 && <li className="ig-small ig-muted">+{gaps.length - 12} more</li>}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
};
