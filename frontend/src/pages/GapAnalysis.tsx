import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Button, SectionHeader, Skeleton, type Tone } from '../design/ui';
import { RefreshCw } from '../design/icons';
import { GapCard, GapHistoryView, GapPathPhaseView, LevelBadge } from '../components/kb/GapAnalysisComponents';
import { formatTime, inlineError, plural } from '../components/insights/helpers';
import { Notice } from '../components/insights/Notice';
import '../components/insights/insights.css';
import { useGapNote } from '../hooks/useGapNote';
import { endpoints } from '../services/api';
import type { GapAnalysisResponse, GapGoalInfo, GapHistorySnapshot } from '../services/api';

/** Gaps listed in the Knowledge gaps block: the "next" gap is shown separately (W3). */
const listedGaps = <T extends { name: string }>(gaps: T[], next: { name: string } | null | undefined): T[] =>
  gaps.filter((g) => g.name !== next?.name);

const statusTone = (status: string): Tone => (status === 'Strong' ? 'success' : status === 'Developing' ? 'warning' : 'danger');

const AnalysisSkeleton = (
  <div className="ig-stack">
    <Skeleton height="4rem" /><Skeleton height="7rem" /><Skeleton height="10rem" />
    <p className="ig-small ig-muted" role="status">Comparing your Second Brain evidence against the goal's domains…</p>
  </div>
);

/**
 * Gap analysis tab: the goal/career-level learning gap engine.
 *
 * Picks a goal (e.g. "Cybersecurity CTF"), evaluates the user's actual Second Brain evidence against every
 * concept in the goal's domains, and answers: what do I know, what am I missing, why, what should I learn
 * next and what path should I follow. Header-less hub panel.
 */
export const GapAnalysis = () => {
  const navigate = useNavigate();
  const [picked, setPicked] = useState('ctf');
  const [openGap, setOpenGap] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const { noteBusy, noteError, createNote, clearNoteError } = useGapNote();

  const goalsReq = useRequest<GapGoalInfo[]>(['insights', 'gap-goals'], async () => (await endpoints.kb.gaps.domains()).goals ?? [], { retry: false });
  const goals = goalsReq.data ?? [];
  // Keep the current pick unless the backend no longer offers it.
  const selected = goals.length > 0 && !goals.some((g) => g.key === picked) ? goals[0].key : picked;

  const analysis = useRequest<GapAnalysisResponse>(['insights', 'gaps', selected], () => endpoints.kb.gaps.goal(selected));
  // A new analysis has a new `analyzed_at`, so the history key changes and a stale list is never reused.
  const history = useRequest<GapHistorySnapshot[]>(
    ['insights', 'gaps', selected, 'history', analysis.data?.analyzed_at ?? ''],
    async () => (await endpoints.kb.gaps.goalHistory(selected)).history ?? [],
    { enabled: historyOpen && analysis.status === 'ready', retry: false },
  );

  // The explicit user action that recomputes: never done automatically.
  const reanalyze = useMutation(() => endpoints.kb.gaps.analyzeGoal(selected), { success: 'Analysis refreshed from your latest notes.', error: "Couldn't re-analyze" });
  const runReanalyze = async () => {
    setOpenGap(null);
    clearNoteError();
    const r = await reanalyze.mutate();
    if (r.ok) analysis.mutate(() => r.data);
  };

  const pick = (key: string) => {
    setPicked(key);
    setOpenGap(null);
    setHistoryOpen(false);
    clearNoteError();
  };

  const openDoc = (docId: number) => navigate(`/knowledge-base?doc=${docId}`);

  return (
    <div className="ig">
      <p className="ig-intro">
        Goal-level learning gap engine: your Second Brain evidence vs. the knowledge a goal requires — what you know, what you are missing, why it matters, and the exact path to follow.
      </p>

      {goals.length > 0 && (
        <div className="ig-row" role="group" aria-label="Goal">
          {goals.map((g) => (
            <Button key={g.key} variant={selected === g.key ? 'primary' : 'secondary'} aria-pressed={selected === g.key} title={g.description} onClick={() => pick(g.key)}>
              {g.title}
            </Button>
          ))}
        </div>
      )}

      <PageState request={analysis} what="the gap analysis" skeleton={AnalysisSkeleton} isEmpty={() => false}>
        {(result) => {
          // Normalize the result so no payload drift can crash the page: every array/object read below exists.
          const r = {
            ...result,
            summary: result.summary ?? { text: '', priorities: [], strong_areas: [] },
            strengths: result.strengths ?? [],
            gaps: result.gaps ?? [],
            path: result.path ?? [],
            domain_breakdown: result.domain_breakdown ?? [],
            coverage: result.coverage ?? { known: 0, gaps: 0, total: 0, percent: 0 },
          };
          const listed = listedGaps(r.gaps, result.next);
          const newNotes = result.new_notes_since_analysis ?? 0;
          return (
            <>
              <div className="ig-toolbar">
                <div className="ig-grow">
                  {result.cached && (
                    <Notice tone={newNotes > 0 ? 'warning' : 'info'} data-testid="gaps-cached-notice">
                      Showing your saved analysis from <strong>{formatTime(result.analyzed_at)}</strong> — it is reused, not recomputed.
                      {newNotes > 0 ? (
                        <>
                          {' '}<strong>{newNotes} new note{newNotes === 1 ? '' : 's'}</strong> were added to your Second Brain since — click <strong>Re-analyze</strong> to refresh.
                        </>
                      ) : (
                        <> Click <strong>Re-analyze</strong> to refresh it from your latest Second Brain data.</>
                      )}
                    </Notice>
                  )}
                </div>
                <div className="ig-row">
                  <Button
                    leadingIcon={<RefreshCw size={14} aria-hidden="true" />}
                    loading={reanalyze.isPending}
                    onClick={() => void runReanalyze()}
                    title="Recompute this analysis from your latest Second Brain data"
                  >
                    Re-analyze
                  </Button>
                  <Button
                    variant="ghost"
                    loading={historyOpen && history.isFetching}
                    aria-expanded={historyOpen}
                    onClick={() => setHistoryOpen((o) => !o)}
                    title="How this goal's gaps changed across past analyses"
                  >
                    {historyOpen ? 'Hide history' : 'History'}
                  </Button>
                </div>
              </div>

              {historyOpen && (
                <section className="ig-card" aria-label="Analysis history">
                  <PageState request={history} what="analysis history" isEmpty={() => false}>
                    {(snapshots) => <GapHistoryView snapshots={snapshots} />}
                  </PageState>
                </section>
              )}

              {noteError && <Notice tone="danger" role="alert">Could not create the note: {noteError}</Notice>}

              <section className="ig-card ig-summary" aria-label="Summary">
                <p className="ig-summary-text">{r.summary.text || 'Gap analysis complete.'}</p>
                <div className="ig-row">
                  {r.goal && <Badge tone="info" icon={false}>Goal: {r.goal}</Badge>}
                  {r.summary.priorities.length > 0 && <span className="ig-small ig-muted">Top priorities: {r.summary.priorities.join(', ')}</span>}
                </div>
              </section>

              {r.domain_breakdown.length > 0 && (
                <section className="ig-block">
                  <SectionHeader title="Domain readiness" description="How ready you are in each domain this goal needs." />
                  <ul className="ig-cards">
                    {r.domain_breakdown.map((d) => {
                      const strong = d.strong ?? [];
                      const developing = d.developing ?? [];
                      const gapsN = d.gaps ?? [];
                      return (
                        <li key={d.domain} className="ig-card ig-domain">
                          <div className="ig-row">
                            <h3 className="ds-title-card ig-grow">{d.domain}</h3>
                            <Badge tone={statusTone(d.status)}>{d.status}</Badge>
                          </div>
                          <p className="ig-small ig-muted">
                            {strong.length} strong · {developing.length} developing · {plural(gapsN.length, 'gap')}
                          </p>
                          {gapsN.length > 0 && (
                            <ul className="ig-chips">
                              {gapsN.slice(0, 5).map((n) => <li key={n} className="ig-chip">{n}</li>)}
                              {gapsN.length > 5 && <li className="ig-small ig-muted">+{gapsN.length - 5} more</li>}
                            </ul>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              {result.next && (
                <section className="ig-block">
                  <SectionHeader title="Learn this next" description="The single highest-value concept for this goal right now." />
                  <GapCard gap={result.next} open onOpenDoc={openDoc} onCreateNote={(g) => createNote(g, result.goal)} noteBusy={noteBusy === result.next?.name} />
                </section>
              )}

              <section className="ig-block">
                <SectionHeader title={`Your strengths (${r.strengths.length})`} />
                {r.strengths.length > 0 ? (
                  <ul className="ig-chips">
                    {r.strengths.map((s) => (
                      <li key={s.name} className="ig-chip" title={s.why ?? ''}>{s.name} <LevelBadge level={s.level} /></li>
                    ))}
                  </ul>
                ) : (
                  <p className="ig-small ig-muted">No strong evidence yet for this goal — start from the first path phase.</p>
                )}
              </section>

              <section className="ig-block">
                <SectionHeader
                  title={`Knowledge gaps (${listed.length})`}
                  description="Ranked by importance × how little evidence you have. Open a gap for why, prerequisites, learn/practice steps and linked notes."
                />
                {listed.length > 20 && <p className="ig-small ig-muted">Showing the top 20 of {listed.length}.</p>}
                <div className="ig-stack">
                  {listed.slice(0, 20).map((g) => (
                    <GapCard
                      key={g.name}
                      gap={g}
                      open={openGap === g.name}
                      onToggle={() => setOpenGap(openGap === g.name ? null : g.name)}
                      onOpenDoc={openDoc}
                      onCreateNote={(x) => createNote(x, result.goal)}
                      noteBusy={noteBusy === g.name}
                    />
                  ))}
                </div>
              </section>

              {r.path.length > 0 && (
                <section className="ig-block">
                  <SectionHeader
                    title="Recommended learning path"
                    description="Prerequisite-first across all of the goal's domains. Each step links to the Second Brain documents that mention it, and can draft a study note."
                  />
                  <GapPathPhaseView phases={r.path} onOpenDoc={openDoc} onCreateNote={(item) => createNote(item, result.goal)} noteBusy={noteBusy} />
                </section>
              )}

              <p className="ig-small ig-muted">
                Evidence coverage: {r.coverage.known} of {r.coverage.total} target concepts have evidence ({Math.round(r.coverage.percent)}%). Percentages are secondary — the path above tells you what to do next.
              </p>
            </>
          );
        }}
      </PageState>
      {reanalyze.error && <Notice tone="danger" role="alert">{inlineError(reanalyze.error)}</Notice>}
    </div>
  );
};
