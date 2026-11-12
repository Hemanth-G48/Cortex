import { useState } from 'react';
import { endpoints } from '../../services/api';
import type { KbIntegrityReport } from '../../services/api/types/kb';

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
  const [report, setReport] = useState<KbIntegrityReport | null>(null);
  const [busy, setBusy] = useState<'check' | 'repair' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [repaired, setRepaired] = useState(false);

  const check = async () => {
    setBusy('check');
    setError(null);
    setRepaired(false);
    try {
      setReport(await endpoints.kb.integrity.audit());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const repair = async () => {
    const ok = window.confirm(
      'Repair the search index?\n\n' +
        'Affected notes are re-embedded and index rows that point at nothing are removed. ' +
        'No note is deleted. On a large vault this can take a few minutes.',
    );
    if (!ok) return;
    setBusy('repair');
    setError(null);
    try {
      const result = await endpoints.kb.integrity.repair({ dryRun: false, rescanDuplicates: true });
      if (result.after) setReport(result.after);
      setRepaired(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const problems = report
    ? Object.entries(report.checks).filter(([, c]) => c.count > 0)
    : [];
  // A model mismatch needs a full backfill, which repair does not do.
  const repairable = problems.some(([name]) => name !== 'mixed_model_vectors');

  return (
    <section className="card" aria-labelledby="kb-integrity-title" style={{ padding: '1rem', marginBottom: '1rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <h3 id="kb-integrity-title" style={{ fontSize: '0.95rem', margin: 0 }}>Search index integrity</h3>
          <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', margin: '0.2rem 0 0' }}>
            Checks that the search index and knowledge graph still match your notes.
          </p>
        </div>
        <button type="button" className="btn btn-sm btn-ghost" disabled={busy !== null} onClick={() => void check()}>
          {busy === 'check' ? 'Checking…' : report ? 'Check again' : 'Check index'}
        </button>
        {report && !report.ok && repairable && (
          <button type="button" className="btn btn-sm btn-primary" disabled={busy !== null} onClick={() => void repair()}>
            {busy === 'repair' ? 'Repairing…' : 'Repair index'}
          </button>
        )}
      </div>

      <div aria-live="polite">
        {error && (
          <p style={{ fontSize: '0.8rem', color: '#ef4444', margin: '0.6rem 0 0' }}>
            Couldn’t check the index: {error}
          </p>
        )}

        {report && report.ok && (
          <p style={{ fontSize: '0.8rem', color: '#22c55e', margin: '0.6rem 0 0' }}>
            {repaired ? 'Repaired. ' : ''}
            The index matches your notes: {report.totals.documents.toLocaleString()} notes,{' '}
            {report.totals.embeddings.toLocaleString()} passages searchable.
          </p>
        )}

        {report?.embedding_space && (
          <p style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', margin: '0.4rem 0 0' }}>
            Embedding model: {report.embedding_space.model} ({report.embedding_space.provider},{' '}
            {report.embedding_space.dim} dimensions)
          </p>
        )}

        {report && !report.ok && (
          <>
            <p style={{ fontSize: '0.8rem', margin: '0.6rem 0 0.35rem' }}>
              {repaired ? 'Repair finished, but some problems remain:' : 'The index has drifted from your notes:'}
            </p>
            <ul style={{ fontSize: '0.8rem', margin: 0, paddingLeft: '1.1rem' }}>
              {problems.map(([name, c]) => (
                <li key={name}>
                  {CHECK_LABELS[name] ?? name}: <strong>{c.count.toLocaleString()}</strong>
                  {c.documents ? ` (${c.documents.toLocaleString()} notes)` : ''}
                </li>
              ))}
            </ul>
            {!repairable && (
              <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', margin: '0.4rem 0 0' }}>
                This needs every note re-embedded with the current model. From the backend
                folder run <code>python -m app.cli.kb backfill</code>.
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
};
