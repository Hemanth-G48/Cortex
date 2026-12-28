import { useId, useState } from 'react';
import { PageState } from '../../app/PageState';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { Badge, Button, Field, Input, Select, Skeleton, useConfirm, type Tone } from '../../design/ui';
import { endpoints } from '../../services/api';
import type { KbEmbeddingSpaceInfo, KbEmbeddingSpacesOverview } from '../../services/api/types/kb';
import { inlineError } from '../insights/helpers';
import { Meter } from '../insights/Meter';
import { Notice } from '../insights/Notice';
import '../insights/insights.css';

const STATUS: Record<string, { label: string; tone: Tone; meaning: string }> = {
  active: { label: 'In use', tone: 'success', meaning: 'Search and new notes use this model.' },
  building: { label: 'Building', tone: 'info', meaning: 'Being built beside the model in use. Search is not affected.' },
  ready: { label: 'Ready', tone: 'primary', meaning: 'Complete and checked. Can be switched to.' },
  failed: { label: 'Stopped', tone: 'danger', meaning: 'The build stopped. It can be resumed.' },
  retired: { label: 'Kept', tone: 'neutral', meaning: 'No longer in use. Its vectors are kept until you delete them.' },
  purged: { label: 'Deleted', tone: 'neutral', meaning: 'Its vectors were deleted.' },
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

const jobIsLive = (s: KbEmbeddingSpaceInfo) => s.job?.status === 'queued' || s.job?.status === 'running';

interface Job { label: string; work: () => Promise<string> }

interface RowProps {
  space: KbEmbeddingSpaceInfo;
  isRollbackTarget: boolean;
  busy: boolean;
  act: (job: Job) => void;
}

function SpaceRow({ space: s, isRollbackTarget, busy, act }: RowProps) {
  const confirm = useConfirm();
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const status = STATUS[s.status] ?? STATUS.retired;
  const live = jobIsLive(s);
  const complete = s.missing_chunks === 0;
  const failedChecks = s.validation
    ? Object.entries(s.validation.checks).filter(([, c]) => !c.ok).map(([name]) => CHECK_LABELS[name] ?? name)
    : [];
  const percent = s.job && s.job.total_items > 0 ? Math.round((s.job.processed_items / s.job.total_items) * 100) : 0;

  return (
    <li className="ig-space">
      <div className="ig-row">
        <Badge tone={status.tone}>{status.label}</Badge>
        <strong className="ig-wrap">{s.model}</strong>
        <span className="ig-small ig-muted">
          {s.provider} · {s.dim} dimensions · {s.vector_count.toLocaleString()} vectors
          {s.missing_chunks !== null && s.missing_chunks > 0
            ? ` · ${s.missing_chunks.toLocaleString()} of ${s.chunk_total.toLocaleString()} passages still to do`
            : ''}
        </span>
      </div>
      <p className="ig-small ig-muted">{status.meaning}</p>

      {live && s.job && (
        <div className="ig-stack">
          <Meter value={percent} label={`Building ${s.model}`} tone="info" />
          <span className="ig-small ig-muted">
            {s.job.processed_items.toLocaleString()} of {s.job.total_items.toLocaleString()} passages embedded
          </span>
        </div>
      )}

      {s.last_error && s.status === 'failed' && (
        <Notice tone="danger" role="alert">{s.last_error === 'cancelled' ? 'Cancelled.' : `Stopped: ${s.last_error}`}</Notice>
      )}

      {s.validation && (s.status === 'building' || s.status === 'ready') && (
        <Notice tone={s.validation.ok ? 'success' : 'warning'}>
          {s.validation.ok
            ? `Checked ${new Date(s.validation.checked_at + 'Z').toLocaleString()}: all ${Object.keys(s.validation.checks).length} checks passed.`
            : `Check failed: ${failedChecks.join('; ')}. It cannot be switched to until this passes.`}
        </Notice>
      )}

      <div className="ig-row">
        {s.status === 'building' && !live && complete && (
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => act({
              label: `Checking ${s.model}…`,
              work: async () => {
                const report = await endpoints.kb.embeddingSpaces.validate(s.id);
                return report.ok ? `${s.model} passed every check and is ready.` : `${s.model} failed its check. Nothing was changed.`;
              },
            })}
          >
            Check
          </Button>
        )}
        {(s.status === 'failed' || (s.status === 'building' && !live && !complete)) && (
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => act({
              label: `Resuming ${s.model}…`,
              work: async () => {
                await endpoints.kb.embeddingSpaces.resume(s.id);
                return `Resumed building ${s.model}.`;
              },
            })}
          >
            Resume
          </Button>
        )}
        {s.status === 'ready' && (
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={async () => {
              if (!(await confirm({ title: `Switch search to ${s.model}?`, message: "The current model's vectors are kept, and you can switch back.", confirmLabel: 'Switch search' }))) return;
              act({
                label: `Switching to ${s.model}…`,
                work: async () => {
                  await endpoints.kb.embeddingSpaces.activate(s.id);
                  return `Search now uses ${s.model}. The previous model is kept; you can switch back.`;
                },
              });
            }}
          >
            Switch to this model
          </Button>
        )}
        {(s.status === 'building' || s.status === 'ready') && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => act({
              label: `Cancelling ${s.model}…`,
              work: async () => {
                await endpoints.kb.embeddingSpaces.cancel(s.id);
                return `Cancelled. The vectors built so far for ${s.model} are kept until you delete them.`;
              },
            })}
          >
            Cancel
          </Button>
        )}
        {isRollbackTarget && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={async () => {
              if (!(await confirm({ title: `Switch search back to ${s.model}?`, message: 'The model in use now is kept too.', confirmLabel: 'Switch back' }))) return;
              act({
                label: `Switching back to ${s.model}…`,
                work: async () => {
                  const r = await endpoints.kb.embeddingSpaces.rollback();
                  return `Search uses ${s.model} again. ${r.caught_up_passages} passage(s) written since were added to it.`;
                },
              });
            }}
          >
            Switch back to this model
          </Button>
        )}
        {(s.status === 'retired' || s.status === 'failed') && s.vector_count > 0 && confirmKey === null && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmKey('')}>Delete vectors…</Button>
        )}
      </div>

      {confirmKey !== null && (
        <form
          className="ig-purge"
          onSubmit={(e) => {
            e.preventDefault();
            if (confirmKey !== s.space_key) return;
            setConfirmKey(null);
            act({
              label: `Deleting the vectors of ${s.model}…`,
              work: async () => {
                const r = await endpoints.kb.embeddingSpaces.purge(s.id, s.space_key);
                return `Deleted ${(r.deleted ?? 0).toLocaleString()} vectors of ${s.model}. No note was changed.`;
              },
            });
          }}
        >
          <Field
            label={
              <>
                This deletes {s.vector_count.toLocaleString()} vectors of {s.model} and nothing else
                {isRollbackTarget ? '. You will no longer be able to switch back to it' : ''}. To confirm, type{' '}
                <code>{s.space_key}</code>
              </>
            }
          >
            <Input value={confirmKey} onChange={(e) => setConfirmKey(e.target.value)} autoComplete="off" />
          </Field>
          <div className="ig-row">
            <Button type="submit" size="sm" variant="danger" disabled={busy || confirmKey !== s.space_key}>Delete</Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirmKey(null)}>Keep</Button>
          </div>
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
  const [message, setMessage] = useState<string | null>(null);
  const [provider, setProvider] = useState('fastembed');
  const [model, setModel] = useState('');
  const titleId = useId();

  // The overview is polled every 2 s only while a build runs (visibility-aware), then it stops.
  const [building, setBuilding] = useState(false);
  const request = useRequest<KbEmbeddingSpacesOverview>(['insights', 'embedding-spaces'], async () => {
    const overview = await endpoints.kb.embeddingSpaces.list();
    setBuilding(overview.spaces.some(jobIsLive));
    return overview;
  }, { pollMs: building ? 2000 : undefined });
  const info = request.data;

  const job = useMutation(async ({ work }: Job) => work(), { error: "That didn't work" });
  const act = (j: Job) => {
    setMessage(j.label);
    void job.mutate(j).then((r) => {
      setMessage(r.ok ? r.data : `Not done: ${inlineError(r.error)}`);
      request.reload();
    });
  };
  const busy = job.isPending;

  const activeSpace = info?.spaces.find((s) => s.status === 'active');
  const migrating = info?.spaces.some((s) => s.status === 'building' || s.status === 'ready') ?? false;
  const [, activeModel = '', activeDim = ''] = info ? (info.active.match(/^[^:]+:(.*):(\d+)$/) ?? []) : [];

  return (
    <section className="ig-card ig-panel" aria-labelledby={`${titleId}-title`}>
      <h3 id={`${titleId}-title`} className="ds-title-section">Embedding model</h3>
      <PageState request={request} what="embedding models" isEmpty={() => false} skeleton={<div className="ig-stack"><Skeleton height="1rem" /><Skeleton height="3rem" /></div>}>
        {(o) => (
          <>
            <p className="ig-body">
              Search uses <strong>{activeModel || o.active}</strong>
              {activeDim ? ` (${activeDim} dimensions` : ''}
              {activeSpace ? `, ${activeSpace.vector_count.toLocaleString()} vectors)` : activeDim ? ')' : ''}.
            </p>
            {o.configured_differs && (
              <p className="ig-small ig-muted">
                The settings name a different model ({o.configured}). It is not used until you build it below and switch to it.
              </p>
            )}

            {o.spaces.length > 0 && (
              <ul className="ig-spaces">
                {o.spaces.map((s) => (
                  <SpaceRow key={s.id} space={s} busy={busy} act={act} isRollbackTarget={s.status === 'retired' && s.space_key === o.rollback_to} />
                ))}
              </ul>
            )}

            <form
              className="ig-toolbar"
              onSubmit={(e) => {
                e.preventDefault();
                act({
                  label: 'Starting…',
                  work: async () => {
                    const s = await endpoints.kb.embeddingSpaces.migrate(provider === 'fastembed' ? { provider, model: model.trim() } : { provider });
                    setModel('');
                    return `Building ${s.model} beside the model in use. Search is not affected.`;
                  },
                });
              }}
            >
              <Field label="Build another model">
                <Select value={provider} onChange={(e) => setProvider(e.target.value)}>
                  <option value="fastembed">Local sentence model</option>
                  <option value="hash">Hash fallback (no model)</option>
                </Select>
              </Field>
              {provider === 'fastembed' && (
                <Field label="Model name" className="ig-grow">
                  <Input placeholder="sentence-transformers/all-MiniLM-L6-v2" value={model} onChange={(e) => setModel(e.target.value)} required />
                </Field>
              )}
              <Button
                type="submit"
                disabled={busy || migrating || (provider === 'fastembed' && !model.trim())}
                title={migrating ? 'Finish or cancel the model being built first' : undefined}
              >
                Start building
              </Button>
            </form>
            <p className="ig-small ig-muted">
              A new model is built beside the one in use, checked, and only then switched to. Nothing is deleted unless you delete it.
            </p>
          </>
        )}
      </PageState>
      <div role="status" aria-live="polite" className="ig-live">{message}</div>
    </section>
  );
};
