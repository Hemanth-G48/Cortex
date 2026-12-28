import { useId, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageState } from '../app/PageState';
import { useMutation, type MutationResult } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Button, SectionHeader, Skeleton, type Tone } from '../design/ui';
import { RefreshCw } from '../design/icons';
import { IndexIntegrityCard } from '../components/kb/IndexIntegrityCard';
import { EmbeddingSpacesCard } from '../components/kb/EmbeddingSpacesCard';
import { inlineError, plural } from '../utils/insights';
import { Meter } from '../components/insights/Meter';
import { Notice } from '../components/insights/Notice';
import '../components/shared/insights.css';
import { endpoints } from '../services/api';
import type { KbConceptGap, KbGapsResponse, KbHealth, KbMemoryItem, KbMissingNoteSuggestion, KbOutdatedNote } from '../services/api';

const healthLabel = (score: number): { label: string; tone: Tone } =>
  score >= 80 ? { label: 'Healthy', tone: 'success' } : score >= 50 ? { label: 'Needs attention', tone: 'warning' } : { label: 'At risk', tone: 'danger' };

const meterTone = (pct: number) => (pct >= 80 ? 'success' : pct >= 50 ? 'warning' : 'danger');
const ids = (list: number[]) => `#${list.slice(0, 6).join(', #')}${list.length > 6 ? '…' : ''}`;
const REASON: Record<KbOutdatedNote['reason'], { label: string; tone: Tone }> = {
  contradiction: { label: 'Contradiction', tone: 'danger' },
  material_changed: { label: 'Material changed', tone: 'warning' },
  stale: { label: 'Stale', tone: 'info' },
};

interface SignalCardProps {
  title: string;
  count: number;
  detail: string;
  hint: string;
}

const SignalCard = ({ title, count, detail, hint }: SignalCardProps) => (
  <li className="ig-card ig-signal">
    <div className="ig-signal-head">
      <h3 className="ds-title-card">{title}</h3>
      <Badge tone={count === 0 ? 'success' : 'warning'}>{count === 0 ? 'None' : String(count)}</Badge>
    </div>
    <p className="ig-signal-detail">{detail}</p>
    <p className="ig-muted ig-small">{hint}</p>
  </li>
);

const ListSkeleton = <div className="ig-stack"><Skeleton height="1rem" width="40%" /><Skeleton height="2.5rem" /><Skeleton height="2.5rem" /></div>;
const HeroSkeleton = <div className="ig-card ig-stack"><Skeleton height="2rem" width="20%" /><Skeleton height="0.75rem" /></div>;

const Panel = ({ title, description, actions, children }: { title: string; description?: ReactNode; actions?: ReactNode; children: ReactNode }) => (
  <section className="ig-card ig-panel" aria-label={title}>
    <SectionHeader title={title} description={description} actions={actions} />
    {children}
  </section>
);

/** Knowledge health tab: score, signals, missing knowledge, concept gaps, suggestions, outdated notes, learning memory, search index. */
export const KbInsights = () => {
  const navigate = useNavigate();
  const idBase = useId();
  const [actionError, setActionError] = useState<string | null>(null);

  const health = useRequest<KbHealth>(['kb', 'health'], () => endpoints.kb.health(), { staleTime: 120_000 });
  const coverage = useRequest<KbGapsResponse>(['insights', 'coverage'], () => endpoints.kb.gaps.all());
  const concepts = useRequest<KbConceptGap[]>(['insights', 'concepts'], async () => (await endpoints.kb.gaps.concepts()).items);
  const suggestions = useRequest<KbMissingNoteSuggestion[]>(['insights', 'suggestions'], async () => (await endpoints.kb.missingNotes.list()).items);
  const outdated = useRequest<KbOutdatedNote[]>(['insights', 'outdated'], async () => (await endpoints.kb.outdated.review()).items);
  const memory = useRequest<KbMemoryItem[]>(['insights', 'memory'], async () => (await endpoints.kb.memory.get(50)).items);

  const openDoc = (docId: number) => navigate(`/knowledge-base?doc=${docId}`);

  // A failed action says so in an alert next to the lists (and in a toast); nothing is silently dropped.
  const run = async <R,>(pending: Promise<MutationResult<R>>): Promise<MutationResult<R>> => {
    setActionError(null);
    const r = await pending;
    if (!r.ok) setActionError(inlineError(r.error));
    return r;
  };

  const scan = useMutation(() => endpoints.kb.outdated.scan(), {
    invalidate: [['insights', 'outdated']],
    success: (r) => (r.created > 0 ? `Scan finished: ${plural(r.created, 'note')} flagged.` : 'Scan finished: no outdated notes found.'),
    error: "The scan didn't run",
  });
  const resolve = useMutation(({ id, action }: { id: number; action: 'updated' | 'archived' | 'dismissed' }) => endpoints.kb.outdated.resolve(id, action), {
    invalidate: [['insights', 'outdated']],
    success: (_r, v) => (v.action === 'updated' ? 'Marked as updated.' : v.action === 'archived' ? 'Note archived.' : 'Flag dismissed.'),
    error: "That didn't save",
  });
  const generate = useMutation(() => endpoints.kb.missingNotes.generate(), {
    invalidate: [['insights', 'suggestions']],
    success: (r) => (r.items?.length ? `${plural(r.items.length, 'suggestion')} added.` : 'No new suggestions right now.'),
    error: "Couldn't suggest notes",
  });
  const accept = useMutation((id: number) => endpoints.kb.missingNotes.accept(id), {
    invalidate: [['insights', 'suggestions']],
    success: 'Draft note created.',
    error: "Couldn't create the draft",
  });
  const dismiss = useMutation((id: number) => endpoints.kb.missingNotes.dismiss(id), {
    invalidate: [['insights', 'suggestions']],
    success: 'Suggestion dismissed.',
    error: "That didn't save",
  });

  const reloadAll = () => {
    [health, coverage, concepts, suggestions, outdated, memory].forEach((r) => r.reload());
  };

  return (
    <div className="ig">
      <p className="ig-intro">
        Signals over your vault: orphans, dead links, stale notes, unindexed files, coverage gaps, concept-level gaps, missing notes and outdated notes.
      </p>
      {actionError && <Notice tone="danger" role="alert">{actionError}</Notice>}

      <PageState
        request={health}
        what="knowledge health"
        skeleton={HeroSkeleton}
        isEmpty={(h) => h.document_count === 0}
        empty={{ title: 'No health data yet', description: 'Ingest a few documents first: health is computed from your notes.' }}
      >
        {(h) => {
          const verdict = healthLabel(h.score);
          const gaps = coverage.data?.gaps ?? [];
          const threshold = coverage.data?.threshold ?? 0.2;
          return (
            <>
              <section className="ig-card ig-hero" aria-label="Health score">
                <div className="ig-score">
                  <span className="ig-score-value ig-num">{Math.round(h.score)}</span>
                  <span className="ig-muted ig-small">/ 100 health</span>
                </div>
                <div className="ig-grow ig-stack">
                  <div className="ig-row">
                    <Badge tone={verdict.tone}>{verdict.label}</Badge>
                    <span className="ig-muted ig-small">{h.document_count} documents · {h.edge_count} edges</span>
                  </div>
                  <Meter value={h.score} label="Health score" tone={meterTone(h.score)} />
                </div>
                <Button leadingIcon={<RefreshCw size={14} aria-hidden="true" />} onClick={reloadAll}>Refresh</Button>
              </section>

              <SectionHeader title="Signals" description="Each card is one thing to look at; None means nothing to do." />
              <ul className="ig-signals">
                <SignalCard
                  title="Orphans"
                  count={h.signals.orphans.count}
                  detail={h.signals.orphans.document_ids.length ? ids(h.signals.orphans.document_ids) : 'None — every doc is linked or tagged'}
                  hint="Isolated notes: no edges and no tags. Merge or delete."
                />
                <SignalCard
                  title="Dead links"
                  count={h.signals.dead_links.count}
                  detail={h.signals.dead_links.count ? `${h.signals.dead_links.count} WIKILINK/BACKLINK edge(s) point to missing docs` : 'All links resolve'}
                  hint="Edges whose target document no longer exists."
                />
                <SignalCard
                  title="Stale notes"
                  count={h.signals.stale_notes.count}
                  detail={h.signals.stale_notes.document_ids.length ? ids(h.signals.stale_notes.document_ids) : 'Nothing stale'}
                  hint="Unvisited for a long time — refresh or archive."
                />
                <SignalCard
                  title="Unindexed files"
                  count={h.signals.unindexed_files.count}
                  detail={h.signals.unindexed_files.count
                    ? `${h.signals.unindexed_files.documents[0]?.missing.join(', ') ?? ''}${h.signals.unindexed_files.count > 1 ? ` (+${h.signals.unindexed_files.count - 1} more)` : ''}`
                    : 'Everything embedded, chunked and tagged'}
                  hint="Missing chunks/embeddings/tags — reindex."
                />
                <SignalCard
                  title="Coverage gaps"
                  count={gaps.length}
                  detail={coverage.status === 'error'
                    ? 'Could not be loaded — see Missing knowledge below'
                    : gaps.length ? gaps.slice(0, 3).map((g) => `${g.topic} (${Math.round(g.coverage * 100)}%)`).join(', ') : 'No gaps below threshold'}
                  hint={`Topics below ${Math.round(threshold * 100)}% coverage — capture notes.`}
                />
              </ul>
              {h.signals.orphans.document_ids.length > 0 && (
                <div className="ig-row ig-small">
                  <span className="ig-muted">Review orphan notes:</span>
                  {h.signals.orphans.document_ids.slice(0, 5).map((id) => (
                    <Button key={id} size="sm" variant="ghost" aria-label={`Open note #${id}`} onClick={() => openDoc(id)}>#{id}</Button>
                  ))}
                </div>
              )}
            </>
          );
        }}
      </PageState>

      <div className="ig-grid-2">
        <Panel title="Missing knowledge" description="Topics below the coverage threshold. Capture notes to close them.">
          <PageState
            request={coverage}
            what="coverage gaps"
            skeleton={ListSkeleton}
            isEmpty={(c) => (c.gaps ?? []).length === 0}
            empty={{ title: 'No gaps', description: 'All topics clear the coverage threshold.' }}
          >
            {(c) => (
              <ul className="ig-items">
                {c.gaps.map((g, i) => {
                  const pct = Math.min(100, Math.round(g.coverage * 100));
                  return (
                    <li key={g.topic} className="ig-item">
                      <div className="ig-item-main">
                        <strong id={`${idBase}-gap-${i}`}>{g.topic}</strong>
                        <div className="ig-item-meter">
                          <Meter value={pct} label={`${g.topic} coverage`} tone="warning" />
                          <span className="ig-small ig-num">{pct}% covered</span>
                        </div>
                      </div>
                      <Button size="sm" aria-describedby={`${idBase}-gap-${i}`} onClick={() => navigate('/knowledge-base')}>Go to Second Brain</Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </PageState>
        </Panel>

        <Panel title="Concept-level gaps" description="Quiz errors, retrieval misses and mastery strength.">
          <PageState
            request={concepts}
            what="concept gaps"
            skeleton={ListSkeleton}
            empty={{ title: 'No concept gaps yet', description: 'Answer quiz questions wrong or search for something missing to surface them here.' }}
          >
            {(list) => (
              <ul className="ig-items">
                {list.map((g) => {
                  const pct = Math.min(100, Math.round(g.score * 100));
                  return (
                    <li key={g.concept_id} className="ig-item">
                      <div className="ig-item-main">
                        <strong>{g.concept}</strong>
                        <div className="ig-item-meter">
                          <Meter value={pct} label={`${g.concept} gap score`} tone={meterTone(100 - pct)} />
                          <span className="ig-small ig-muted">
                            {g.evidence.quiz_errors} errors · {g.evidence.retrieval_misses} misses · strength {Math.round(g.evidence.strength * 100)}%
                          </span>
                        </div>
                      </div>
                      {g.sources.length > 0 && (
                        <Button size="sm" variant="ghost" onClick={() => openDoc(g.sources[0].document_id)}>Open {g.sources[0].title}</Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </PageState>
        </Panel>

        <Panel
          title="Missing-note suggestions"
          description="Concepts you study that no note covers."
          actions={<Button size="sm" loading={generate.isPending} onClick={() => void run(generate.mutate())}>Suggest</Button>}
        >
          <PageState
            request={suggestions}
            what="note suggestions"
            skeleton={ListSkeleton}
            empty={{ title: 'Nothing to suggest', description: 'Press Suggest to look for topics and concepts you study that no note covers.' }}
          >
            {(list) => (
              <ul className="ig-items">
                {list.map((s) => (
                  <li key={s.id} className="ig-item">
                    <div className="ig-item-main">
                      <strong>{String(s.concept)}</strong>
                      <span className="ig-small ig-muted">{s.reason}</span>
                      {s.outline.length > 0 && <span className="ig-small ig-mono">{s.outline.slice(0, 3).join(' · ')}{s.outline.length > 3 ? ' …' : ''}</span>}
                    </div>
                    <div className="ig-item-actions">
                      <Button
                        size="sm"
                        variant="primary"
                        loading={accept.isPending}
                        onClick={async () => {
                          const r = await run(accept.mutate(s.id));
                          if (r.ok && r.data.document_id) openDoc(r.data.document_id);
                        }}
                      >
                        Create draft note
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => void run(dismiss.mutate(s.id))}>Dismiss</Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </PageState>
        </Panel>

        <Panel
          title="Outdated notes"
          description="Stale notes, changed materials and contradictions."
          actions={<Button size="sm" loading={scan.isPending} onClick={() => void run(scan.mutate())}>Scan</Button>}
        >
          <PageState
            request={outdated}
            what="outdated notes"
            skeleton={ListSkeleton}
            empty={{ title: 'No open flags', description: 'Run a scan to detect stale notes, changed materials and contradictions.' }}
          >
            {(list) => (
              <ul className="ig-items">
                {list.map((n) => {
                  const reason = REASON[n.reason] ?? { label: n.reason.replaceAll('_', ' '), tone: 'neutral' as Tone };
                  return (
                    <li key={n.id} className="ig-item">
                      <div className="ig-item-main">
                        <button type="button" className="ig-link" onClick={() => openDoc(n.document_id)}>{n.title}</button>
                        <span><Badge tone={reason.tone}>{reason.label}</Badge></span>
                      </div>
                      <div className="ig-item-actions">
                        <Button size="sm" variant="ghost" onClick={() => void run(resolve.mutate({ id: n.id, action: 'updated' }))}>Updated</Button>
                        <Button size="sm" variant="ghost" onClick={() => void run(resolve.mutate({ id: n.id, action: 'archived' }))}>Archive</Button>
                        <Button size="sm" variant="ghost" onClick={() => void run(resolve.mutate({ id: n.id, action: 'dismissed' }))}>Dismiss</Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </PageState>
        </Panel>

        <Panel title="Learning memory" description="How strongly each concept is remembered. Read-only; it builds up as you study.">
          <PageState
            request={memory}
            what="learning memory"
            skeleton={ListSkeleton}
            empty={{ title: 'No memory yet', description: 'Quiz answers, tutor turns, reviews and note views build it up over time.' }}
          >
            {(list) => (
              <ul className="ig-items">
                {list.slice(0, 12).map((m) => {
                  const pct = Math.round(m.strength * 100);
                  return (
                    <li key={m.concept_id} className="ig-memory">
                      <span className="ig-memory-name">{m.concept}</span>
                      <Meter value={pct} label={`${m.concept} strength`} tone={meterTone(pct)} />
                      <span className="ig-small ig-num">{pct}%</span>
                    </li>
                  );
                })}
              </ul>
            )}
          </PageState>
        </Panel>
      </div>

      <SectionHeader title="Search index" description="Check that semantic search still matches your notes, and move to another embedding model safely." />
      <div className="ig-grid-2 ig-top">
        <IndexIntegrityCard />
        <EmbeddingSpacesCard />
      </div>
    </div>
  );
};
