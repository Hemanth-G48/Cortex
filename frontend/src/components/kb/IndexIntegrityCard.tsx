import { useId, useState } from 'react';
import { PageState } from '../../app/PageState';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { Button, Skeleton, useConfirm } from '../../design/ui';
import { endpoints } from '../../services/api';
import type { KbIntegrityReport } from '../../services/api/types/kb';
import { Notice } from '../insights/Notice';
import '../insights/insights.css';

// Plain-language label for each check the backend reports.
const CHECK_LABELS: Record<string, string> = {
  stale_embeddings: 'Search vectors that no longer match their note text',
  orphan_embeddings: 'Search vectors left over from removed text',
  orphan_children: 'Tag links and citations left behind by deleted notes',
  unembedded_chunks: 'Passages missing from semantic search',
  unusable_vectors: 'Search vectors that cannot be read',
  mixed_model_vectors: 'Search vectors made by a different embedding model',
  foreign_space_vectors:
    'Passages left out of semantic search because the embedding model changed',
  dangling_edges: 'Graph links pointing at notes that no longer exist',
  duplicate_self_loops: 'Repeated duplicate counters',
  suspect_duplicate_pairs: 'Duplicate pairs computed from wrong vectors',
};

/**
 * Index integrity: does the search index still match the notes it describes?
 *
 * The check is on demand (it reads every passage). Repair re-derives what is
 * wrong from the notes themselves; it never deletes a note.
 */
export const IndexIntegrityCard = () => {
  const titleId = useId();
  const confirm = useConfirm();
  const [started, setStarted] = useState(false);
  const [repaired, setRepaired] = useState(false);

  // On demand: nothing is requested until the first click. "Check again" reloads; a failure is an error with Retry.
  const audit = useRequest<KbIntegrityReport>(['insights', 'integrity'], () => endpoints.kb.integrity.audit(), { enabled: started, retry: false });
  const fix = useMutation(() => endpoints.kb.integrity.repair({ dryRun: false, rescanDuplicates: true }), {
    error: "Couldn't repair the index",
    success: (r) => (r.after?.ok ? 'Index repaired.' : 'Repair finished.'),
  });

  const check = () => {
    setRepaired(false);
    if (started) audit.reload();
    else setStarted(true);
  };

  const repair = async () => {
    const ok = await confirm({
      title: 'Repair the search index?',
      message:
        'Affected notes are re-embedded and index rows that point at nothing are removed. ' +
        'No note is deleted. On a large vault this can take a few minutes.',
      confirmLabel: 'Repair index',
    });
    if (!ok) return;
    const r = await fix.mutate();
    if (r.ok) {
      const after = r.data.after;
      if (after) audit.mutate(() => after);
      setRepaired(true);
    }
  };

  const report = audit.data;
  const checking = started && audit.isFetching;
  const problems = report ? Object.entries(report.checks).filter(([, c]) => c.count > 0) : [];
  // A model mismatch needs a full backfill, which repair does not do.
  const repairable = problems.some(([name]) => name !== 'mixed_model_vectors');

  return (
    <section className="ig-card ig-panel" aria-labelledby={titleId}>
      <div className="ig-card-head">
        <div className="ig-grow">
          <h3 id={titleId} className="ds-title-section">Search index integrity</h3>
          <p className="ig-small ig-muted">Checks that the search index and knowledge graph still match your notes.</p>
        </div>
        <Button loading={checking} disabled={fix.isPending} onClick={check}>
          {report ? 'Check again' : 'Check index'}
        </Button>
        {report && !report.ok && repairable && (
          <Button variant="primary" loading={fix.isPending} disabled={checking} onClick={() => void repair()}>
            Repair index
          </Button>
        )}
      </div>

      <div aria-live="polite" className="ig-stack">
        {fix.isPending && <p className="ig-small ig-muted">Repairing the index. On a large vault this can take a few minutes.</p>}
        {started && (
          <PageState
            request={audit}
            what="the index check"
            isEmpty={() => false}
            skeleton={<div className="ig-stack"><p className="ig-small ig-muted">Checking every passage. This can take a moment.</p><Skeleton height="1rem" /></div>}
          >
            {(r) => (
              <>
                {r.ok && (
                  <Notice tone="success">
                    {repaired ? 'Repaired. ' : ''}
                    The index matches your notes: {r.totals.documents.toLocaleString()} notes,{' '}
                    {r.totals.embeddings.toLocaleString()} passages searchable.
                  </Notice>
                )}
                {r.embedding_space && (
                  <p className="ig-small ig-muted">
                    Embedding model: {r.embedding_space.model} ({r.embedding_space.provider}, {r.embedding_space.dim} dimensions)
                  </p>
                )}
                {!r.ok && (
                  <>
                    <p className="ig-body">{repaired ? 'Repair finished, but some problems remain:' : 'The index has drifted from your notes:'}</p>
                    <ul className="ig-list">
                      {problems.map(([name, c]) => (
                        <li key={name}>
                          {CHECK_LABELS[name] ?? name}: <strong>{c.count.toLocaleString()}</strong>
                          {c.documents ? ` (${c.documents.toLocaleString()} notes)` : ''}
                        </li>
                      ))}
                    </ul>
                    {!repairable && (
                      <p className="ig-small ig-muted">
                        This needs every note re-embedded with the current model. From the backend folder run <code>python -m app.cli.kb backfill</code>.
                      </p>
                    )}
                  </>
                )}
              </>
            )}
          </PageState>
        )}
      </div>
    </section>
  );
};
