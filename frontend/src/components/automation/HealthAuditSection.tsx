import { Badge, Button, SectionHeader, StatCard, type Tone } from '../../design/ui';
import { RefreshCw } from '../../design/icons';
import { PageState } from '../../app/PageState';
import type { UseRequestResult } from '../../data/useRequest';
import type { HealthAudit, KbOutdatedNote } from '../../services/api';
import type { useHealthActions } from './automationData';
import { formatDateTime } from './format';
import './automation.css';

const OUTDATED: Record<KbOutdatedNote['reason'], { label: string; tone: Tone }> = {
  stale: { label: 'Stale', tone: 'warning' },
  contradiction: { label: 'Contradicts', tone: 'danger' },
  material_changed: { label: 'Material changed', tone: 'info' },
};

const scoreTone = (s: number): { tone: Tone; word: string } =>
  s >= 70 ? { tone: 'success', word: 'Healthy' } : s >= 45 ? { tone: 'warning', word: 'Needs attention' } : { tone: 'danger', word: 'Poor' };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

interface Props {
  request: UseRequestResult<HealthAudit>;
  actions: ReturnType<typeof useHealthActions>;
}

/** Vault health audit: the read-only aggregate plus the explicit dismiss / resolve / archive actions. */
export function HealthAuditSection({ request, actions }: Props) {
  const { busy } = actions;
  return (
    <section className="au-section" aria-label="Vault health audit">
      <SectionHeader
        title="Vault health audit"
        description="Aggregates signals that already exist. Nothing is re-analysed when you open this page."
        actions={
          <Button
            variant="secondary"
            size="sm"
            leadingIcon={<RefreshCw size={14} aria-hidden="true" />}
            loading={actions.rescan.isPending}
            onClick={() => void actions.rescan.mutate()}
          >
            {actions.rescan.isPending ? 'Scanning…' : 'Re-scan'}
          </Button>
        }
      />
      <PageState request={request} what="the vault health audit" isEmpty={() => false}>
        {(audit) => {
          const h = audit.health;
          const score = h.score != null ? scoreTone(h.score) : null;
          return (
            <>
              <div className="au-stats">
                <StatCard
                  label="Health score"
                  value={h.score != null ? `${Math.round(h.score)}/100` : 'Not scored'}
                  hint={score ? <Badge tone={score.tone}>{score.word}</Badge> : undefined}
                />
                <StatCard label="Documents" value={h.document_count ?? '—'} />
                <StatCard label="Links" value={h.edge_count ?? '—'} />
              </div>
              {(h.dead_links > 0 || h.orphans > 0 || h.stale_notes > 0 || h.unindexed_files > 0 || audit.scanned_at) && (
                <div className="au-badges">
                  {h.dead_links > 0 && <Badge tone="danger">{plural(h.dead_links, 'broken link')}</Badge>}
                  {h.orphans > 0 && <Badge tone="warning">{h.orphans} orphaned</Badge>}
                  {h.stale_notes > 0 && <Badge tone="warning">{plural(h.stale_notes, 'stale note')}</Badge>}
                  {h.unindexed_files > 0 && <Badge tone="warning">{plural(h.unindexed_files, 'unindexed file')}</Badge>}
                  {audit.scanned_at && <span className="au-muted">Last scanned {formatDateTime(audit.scanned_at)}</span>}
                </div>
              )}

              <div className="au-groups">
                <div className="au-group">
                  <SectionHeader level={3} title={`Missing notes (${audit.counts.missing_notes ?? 0})`} />
                  <div className="au-panel">
                    {audit.sections.missing_notes.length === 0 ? (
                      <p className="au-allclear">Nothing missing: every studied concept has a note.</p>
                    ) : (
                      <ul className="au-list" aria-label="Missing notes">
                        {audit.sections.missing_notes.map((s) => (
                          <li key={s.id} className="au-row">
                            <Badge tone="info">Note gap</Badge>
                            <span className="au-row-main">
                              <span className="au-row-title">{String(s.concept)}</span>
                              <span className="au-row-meta">{s.reason}</span>
                            </span>
                            <span className="au-row-end">
                              <Button variant="ghost" size="sm" disabled={busy} aria-label={`Dismiss note gap ${String(s.concept)}`} onClick={() => void actions.dismissMissing.mutate(s)}>Dismiss</Button>
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                <div className="au-group">
                  <SectionHeader level={3} title={`Outdated notes (${audit.counts.outdated_notes ?? 0})`} />
                  <div className="au-panel">
                    {audit.sections.outdated_notes.length === 0 ? (
                      <p className="au-allclear">No outdated-note flags are open.</p>
                    ) : (
                      <ul className="au-list" aria-label="Outdated notes">
                        {audit.sections.outdated_notes.map((n) => {
                          const r = OUTDATED[n.reason] ?? OUTDATED.stale;
                          return (
                            <li key={n.id} className="au-row">
                              <Badge tone={r.tone}>{r.label}</Badge>
                              <span className="au-row-main"><span className="au-row-title">{n.title}</span></span>
                              <span className="au-row-end">
                                <Button variant="ghost" size="sm" disabled={busy} aria-label={`Dismiss flag on ${n.title}`} onClick={() => void actions.resolveOutdated.mutate({ note: n, action: 'dismissed' })}>Dismiss</Button>
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>

                <div className="au-group is-wide">
                  <SectionHeader level={3} title={`Near-duplicates (${audit.counts.duplicates ?? 0})`} />
                  <div className="au-panel">
                    {audit.sections.duplicates.length === 0 ? (
                      <p className="au-allclear">No duplicate documents are recorded.</p>
                    ) : (
                      <ul className="au-list" aria-label="Near-duplicates">
                        {audit.sections.duplicates.map((d) => (
                          <li key={`${d.document_id}-${d.duplicate_of_id}`} className="au-row">
                            <Badge tone="warning">Duplicate</Badge>
                            <span className="au-row-main">
                              <span className="au-row-title">{d.title ?? `Document #${d.document_id}`}</span>
                              <span className="au-row-meta">{Math.round((d.similarity ?? 0) * 100)}% similar to {d.duplicate_of_title ?? `document #${d.duplicate_of_id}`}</span>
                            </span>
                            <span className="au-row-end">
                              <Button variant="ghost" size="sm" disabled={busy} aria-label={`Archive ${d.title ?? `document ${d.document_id}`}`} onClick={() => void actions.archive(d)}>Archive</Button>
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>

                <div className="au-group is-wide">
                  <SectionHeader level={3} title={`Low-quality notes (${audit.counts.low_quality ?? 0})`} />
                  <div className="au-panel">
                    {audit.sections.low_quality.length === 0 ? (
                      <p className="au-allclear">No low-quality notes: the vault looks healthy.</p>
                    ) : (
                      <ul className="au-list" aria-label="Low-quality notes">
                        {audit.sections.low_quality.map((q) => (
                          <li key={q.document_id} className="au-row">
                            <Badge tone={q.score < 40 ? 'danger' : 'warning'}><span className="au-num">{q.score}/100</span></Badge>
                            <span className="au-row-main"><span className="au-row-title">{q.title}</span></span>
                            <span className="au-row-end au-muted">{q.doc_type}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </div>
            </>
          );
        }}
      </PageState>
    </section>
  );
}
