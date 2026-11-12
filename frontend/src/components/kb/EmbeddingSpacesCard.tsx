import { useCallback, useEffect, useId, useState } from 'react';
import { endpoints } from '../../services/api';
import type { KbEmbeddingSpaceInfo, KbEmbeddingSpacesOverview } from '../../services/api/types/kb';
import { usePolling } from '../../hooks/usePolling';

const STATUS: Record<string, { label: string; color: string; meaning: string }> = {
  active: { label: 'In use', color: '#10b981', meaning: 'Search and new notes use this model.' },
  building: { label: 'Building', color: '#3b82f6', meaning: 'Being built beside the model in use. Search is not affected.' },
  ready: { label: 'Ready', color: '#8b5cf6', meaning: 'Complete and checked. Can be switched to.' },
  failed: { label: 'Stopped', color: '#ef4444', meaning: 'The build stopped. It can be resumed.' },
  retired: { label: 'Kept', color: '#6b7280', meaning: 'No longer in use. Its vectors are kept until you delete them.' },
  purged: { label: 'Deleted', color: '#9ca3af', meaning: 'Its vectors were deleted.' },
};

const CHECK_LABELS: Record<string, string> = {
  coverage: 'every passage has a vector',
  dimensions: 'vector sizes match the model',
  duplicates: 'no duplicate vectors',
  orphans: 'no vectors without a passage',
  incompatible: 'no vectors from another model',
  stale: 'vectors match the current text',
  isolated_index: 'its index holds only its own vectors',
  retrieval: 'search finds known passages',
};

const small = { fontSize: '0.75rem', color: 'var(--text-secondary)' } as const;
const jobIsLive = (s: KbEmbeddingSpaceInfo) => s.job?.status === 'queued' || s.job?.status === 'running';

interface RowProps {
  space: KbEmbeddingSpaceInfo;
  isRollbackTarget: boolean;
  busy: boolean;
  act: (label: string, work: () => Promise<string>) => void;
}

function SpaceRow({ space: s, isRollbackTarget, busy, act }: RowProps) {
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const confirmId = useId();
  const status = STATUS[s.status] ?? STATUS.retired;
  const live = jobIsLive(s);
  const complete = s.missing_chunks === 0;
  const failedChecks = s.validation
    ? Object.entries(s.validation.checks).filter(([, c]) => !c.ok).map(([name]) => CHECK_LABELS[name] ?? name)
    : [];
  const percent = s.job && s.job.total_items > 0 ? Math.round((s.job.processed_items / s.job.total_items) * 100) : 0;

  return (
    <li className="card" style={{ padding: '0.7rem 0.9rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
      <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap' }}>
        <span
          title={status.meaning}
          style={{
            fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', color: status.color,
            background: `${status.color}1a`, padding: '0.15rem 0.5rem', borderRadius: 999,
          }}
        >
          {status.label}
        </span>
        <strong style={{ fontSize: '0.85rem', overflowWrap: 'anywhere' }}>{s.model}</strong>
        <span style={small}>
          {s.provider} · {s.dim} dimensions · {s.vector_count.toLocaleString()} vectors
          {s.missing_chunks !== null && s.missing_chunks > 0
            ? ` · ${s.missing_chunks.toLocaleString()} of ${s.chunk_total.toLocaleString()} passages still to do`
            : ''}
        </span>
      </div>
      <div style={small}>{status.meaning}</div>

      {live && s.job && (
        <div>
          <div
            role="progressbar"
            aria-label={`Building ${s.model}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            style={{ height: 6, borderRadius: 3, background: 'var(--muted, #e5e7eb)', overflow: 'hidden' }}
          >
            <div style={{ height: '100%', width: `${percent}%`, background: '#3b82f6', transition: 'width 0.4s' }} />
          </div>
          <div style={small}>
            {s.job.processed_items.toLocaleString()} of {s.job.total_items.toLocaleString()} passages embedded
          </div>
        </div>
      )}

      {s.last_error && s.status === 'failed' && (
        <div role="alert" style={{ fontSize: '0.75rem', color: '#ef4444' }}>
          {s.last_error === 'cancelled' ? 'Cancelled.' : `Stopped: ${s.last_error}`}
        </div>
      )}

      {s.validation && (s.status === 'building' || s.status === 'ready') && (
        <div style={{ fontSize: '0.75rem', color: s.validation.ok ? '#10b981' : '#ef4444' }}>
          {s.validation.ok
            ? `Checked ${new Date(s.validation.checked_at + 'Z').toLocaleString()}: all ${Object.keys(s.validation.checks).length} checks passed.`
            : `Check failed: ${failedChecks.join('; ')}. It cannot be switched to until this passes.`}
        </div>
      )}

      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
        {s.status === 'building' && !live && complete && (
          <button
            type="button" className="btn btn-sm btn-primary" disabled={busy}
            onClick={() => act(`Checking ${s.model}…`, async () => {
              const report = await endpoints.kb.embeddingSpaces.validate(s.id);
              return report.ok ? `${s.model} passed every check and is ready.` : `${s.model} failed its check. Nothing was changed.`;
            })}
          >
            Check
          </button>
        )}
        {(s.status === 'failed' || (s.status === 'building' && !live && !complete)) && (
          <button
            type="button" className="btn btn-sm btn-primary" disabled={busy}
            onClick={() => act(`Resuming ${s.model}…`, async () => {
              await endpoints.kb.embeddingSpaces.resume(s.id);
              return `Resumed building ${s.model}.`;
            })}
          >
            Resume
          </button>
        )}
        {s.status === 'ready' && (
          <button
            type="button" className="btn btn-sm btn-primary" disabled={busy}
            onClick={() => {
              if (!window.confirm(`Switch search to ${s.model}?\n\nThe current model's vectors are kept, and you can switch back.`)) return;
              act(`Switching to ${s.model}…`, async () => {
                await endpoints.kb.embeddingSpaces.activate(s.id);
                return `Search now uses ${s.model}. The previous model is kept; you can switch back.`;
              });
            }}
          >
            Switch to this model
          </button>
        )}
        {(s.status === 'building' || s.status === 'ready') && (
          <button
            type="button" className="btn btn-sm btn-ghost" disabled={busy}
            onClick={() => act(`Cancelling ${s.model}…`, async () => {
              await endpoints.kb.embeddingSpaces.cancel(s.id);
              return `Cancelled. The vectors built so far for ${s.model} are kept until you delete them.`;
            })}
          >
            Cancel
          </button>
        )}
        {isRollbackTarget && (
          <button
            type="button" className="btn btn-sm btn-ghost" disabled={busy}
            onClick={() => {
              if (!window.confirm(`Switch search back to ${s.model}?\n\nThe model in use now is kept too.`)) return;
              act(`Switching back to ${s.model}…`, async () => {
                const r = await endpoints.kb.embeddingSpaces.rollback();
                return `Search uses ${s.model} again. ${r.caught_up_passages} passage(s) written since were added to it.`;
              });
            }}
          >
            Switch back to this model
          </button>
        )}
        {(s.status === 'retired' || s.status === 'failed') && s.vector_count > 0 && confirmKey === null && (
          <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setConfirmKey('')}>
            Delete vectors…
          </button>
        )}
      </div>

      {confirmKey !== null && (
        <form
          style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}
          onSubmit={(e) => {
            e.preventDefault();
            if (confirmKey !== s.space_key) return;
            setConfirmKey(null);
            act(`Deleting the vectors of ${s.model}…`, async () => {
              const r = await endpoints.kb.embeddingSpaces.purge(s.id, s.space_key);
              return `Deleted ${(r.deleted ?? 0).toLocaleString()} vectors of ${s.model}. No note was changed.`;
            });
          }}
        >
          <label htmlFor={confirmId} style={{ fontSize: '0.75rem', flexBasis: '100%' }}>
            This deletes {s.vector_count.toLocaleString()} vectors of {s.model} and nothing else
            {isRollbackTarget ? '. You will no longer be able to switch back to it' : ''}. To confirm, type{' '}
            <code>{s.space_key}</code>
          </label>
          <input
            id={confirmId}
            className="form-input"
            style={{ flex: 1, minWidth: 220, fontSize: '0.75rem' }}
            value={confirmKey}
            onChange={(e) => setConfirmKey(e.target.value)}
            autoComplete="off"
          />
          <button type="submit" className="btn btn-sm btn-ghost" disabled={busy || confirmKey !== s.space_key}>
            Delete
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirmKey(null)}>
            Keep
          </button>
        </form>
      )}
    </li>
  );
}

/**
 * Embedding models: which one search uses, and moving to another one safely.
 *
 * A new model is built beside the one in use, checked, and only then switched
 * to. The previous model's vectors stay until they are deleted on purpose, so
 * the switch can be undone.
 */
export const EmbeddingSpacesCard = () => {
  const [info, setInfo] = useState<KbEmbeddingSpacesOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [provider, setProvider] = useState('fastembed');
  const [model, setModel] = useState('');
  const modelId = useId();
  const providerId = useId();

  const load = useCallback(async () => {
    try {
      setInfo(await endpoints.kb.embeddingSpaces.list());
      setError(null);
    } catch (e) {
      setError((e as Error).message || 'request failed');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const building = info?.spaces.some(jobIsLive) ?? false;
  usePolling(() => void load(), 2000, building);

  const act = (label: string, work: () => Promise<string>) => {
    setBusy(true);
    setMessage(label);
    work()
      .then((done) => setMessage(done))
      .catch((e: Error) => setMessage(`Not done: ${e.message}`))
      .finally(() => {
        setBusy(false);
        void load();
      });
  };

  const activeSpace = info?.spaces.find((s) => s.status === 'active');
  const migrating = info?.spaces.some((s) => s.status === 'building' || s.status === 'ready') ?? false;
  const [, activeModel = '', activeDim = ''] = info ? (info.active.match(/^[^:]+:(.*):(\d+)$/) ?? []) : [];

  return (
    <section className="card" aria-labelledby="kb-embedding-spaces-heading" style={{ padding: '1rem', marginBottom: '1rem' }}>
      <h3 id="kb-embedding-spaces-heading" style={{ margin: 0, fontSize: '0.95rem' }}>
        Embedding model
      </h3>
      {error && (
        <p role="alert" style={{ fontSize: '0.8rem', color: '#ef4444', margin: '0.5rem 0 0' }}>
          Couldn’t load embedding models: {error}{' '}
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void load()}>
            Retry
          </button>
        </p>
      )}
      {info && (
        <>
          <p style={{ fontSize: '0.82rem', margin: '0.4rem 0 0.2rem' }}>
            Search uses <strong>{activeModel || info.active}</strong>
            {activeDim ? ` (${activeDim} dimensions` : ''}
            {activeSpace ? `, ${activeSpace.vector_count.toLocaleString()} vectors)` : activeDim ? ')' : ''}.
          </p>
          {info.configured_differs && (
            <p style={{ ...small, margin: '0 0 0.4rem' }}>
              The settings name a different model ({info.configured}). It is not used until you
              build it below and switch to it.
            </p>
          )}

          {info.spaces.length > 0 && (
            <ul style={{ listStyle: 'none', margin: '0.6rem 0', padding: 0, display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {info.spaces.map((s) => (
                <SpaceRow
                  key={s.id}
                  space={s}
                  busy={busy}
                  act={act}
                  isRollbackTarget={s.status === 'retired' && s.space_key === info.rollback_to}
                />
              ))}
            </ul>
          )}

          <form
            style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'end', marginTop: '0.6rem' }}
            onSubmit={(e) => {
              e.preventDefault();
              act('Starting…', async () => {
                const s = await endpoints.kb.embeddingSpaces.migrate(
                  provider === 'fastembed' ? { provider, model: model.trim() } : { provider },
                );
                setModel('');
                return `Building ${s.model} beside the model in use. Search is not affected.`;
              });
            }}
          >
            <div>
              <label htmlFor={providerId} className="form-label">Build another model</label>
              <select id={providerId} className="form-input" value={provider} onChange={(e) => setProvider(e.target.value)}>
                <option value="fastembed">Local sentence model</option>
                <option value="hash">Hash fallback (no model)</option>
              </select>
            </div>
            {provider === 'fastembed' && (
              <div style={{ flex: 1, minWidth: 240 }}>
                <label htmlFor={modelId} className="form-label">Model name</label>
                <input
                  id={modelId}
                  className="form-input"
                  style={{ width: '100%' }}
                  placeholder="sentence-transformers/all-MiniLM-L6-v2"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  required
                />
              </div>
            )}
            <button
              type="submit"
              className="btn btn-ghost"
              disabled={busy || migrating || (provider === 'fastembed' && !model.trim())}
              title={migrating ? 'Finish or cancel the model being built first' : undefined}
            >
              Start building
            </button>
          </form>
          <p style={{ ...small, margin: '0.4rem 0 0' }}>
            A new model is built beside the one in use, checked, and only then switched to. Nothing
            is deleted unless you delete it.
          </p>
        </>
      )}
      <div role="status" aria-live="polite" style={{ fontSize: '0.8rem', marginTop: message ? '0.6rem' : 0 }}>
        {message}
      </div>
    </section>
  );
};
