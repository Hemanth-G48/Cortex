/**
 * The "Embedding model" card: which model search uses, a migration's progress
 * and failures, its validation result, and feedback on switching, switching
 * back and deleting.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { EmbeddingSpacesCard as Card } from '../components/kb/EmbeddingSpacesCard';
import { ConfirmProvider } from '../design/ui';
import { ApiError } from '../data/errors';

const api = vi.hoisted(() => ({
  list: vi.fn(),
  migrate: vi.fn(),
  resume: vi.fn(),
  cancel: vi.fn(),
  validate: vi.fn(),
  activate: vi.fn(),
  rollback: vi.fn(),
  purge: vi.fn(),
}));

vi.mock('../services/api', () => ({ endpoints: { kb: { embeddingSpaces: api } } }));

const BGE = 'fastembed:BAAI/bge-small-en-v1.5:384';
const MINILM = 'fastembed:sentence-transformers/all-MiniLM-L6-v2:384';

const space = (over: Record<string, unknown>) => ({
  id: 1,
  space_key: BGE,
  provider: 'fastembed',
  model: 'BAAI/bge-small-en-v1.5',
  dim: 384,
  status: 'active',
  created_at: null,
  activated_at: null,
  retired_at: null,
  purged_at: null,
  vector_count: 5772,
  document_count: 1572,
  chunk_total: 5772,
  missing_chunks: 0,
  last_error: null,
  previous_space_id: null,
  job: null,
  validation: null,
  validated_at: null,
  ...over,
});

const candidate = (over: Record<string, unknown>) =>
  space({ id: 2, space_key: MINILM, model: 'sentence-transformers/all-MiniLM-L6-v2', ...over });

const overview = (spaces: unknown[], over: Record<string, unknown> = {}) => ({
  active: BGE,
  active_id: 1,
  configured: BGE,
  configured_differs: false,
  rollback_to: null,
  spaces,
  ...over,
});

// The active model is also named in the summary line; the row is the one in the list.
const row = (model: string) =>
  screen.getAllByText(model).map((el) => el.closest('li')).find(Boolean) as HTMLElement;

// The card confirms switches in the design-system dialog (no native confirm), so it needs the provider.
const EmbeddingSpacesCard = () => <ConfirmProvider><Card /></ConfirmProvider>;

// Answer the open confirm dialog; returns the dialog so a test can read its text.
const answer = async (button: string) => {
  const dialog = await screen.findByRole('dialog');
  const text = dialog.textContent ?? '';
  fireEvent.click(within(dialog).getByRole('button', { name: button }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  return text;
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Embedding model card', () => {
  it('names the model search uses', async () => {
    api.list.mockResolvedValue(overview([space({})]));
    render(<EmbeddingSpacesCard />);

    const line = await screen.findByText(/Search uses/);
    expect(line).toHaveTextContent('Search uses BAAI/bge-small-en-v1.5 (384 dimensions, 5,772 vectors).');
    expect(within(row('BAAI/bge-small-en-v1.5')).getByText('In use')).toBeInTheDocument();
  });

  it('says when the settings name a model that is not in use', async () => {
    api.list.mockResolvedValue(overview([space({})], { configured: MINILM, configured_differs: true }));
    render(<EmbeddingSpacesCard />);

    expect(await screen.findByText(/It is not used until you build it below and switch to it/)).toBeInTheDocument();
  });

  it('shows progress while a model is being built, and offers no switch', async () => {
    api.list.mockResolvedValue(
      overview([
        space({}),
        candidate({
          status: 'building', vector_count: 1200, missing_chunks: 4572,
          job: { id: 9, status: 'running', processed_items: 1200, total_items: 5772, error: null },
        }),
      ]),
    );
    render(<EmbeddingSpacesCard />);

    const item = within(await waitFor(() => row('sentence-transformers/all-MiniLM-L6-v2')));
    expect(item.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '21');
    expect(item.getByText('1,200 of 5,772 passages embedded')).toBeInTheDocument();
    expect(item.getByText(/Search is not affected/)).toBeInTheDocument();
    expect(item.queryByRole('button', { name: /Switch to this model/ })).not.toBeInTheDocument();
    expect(item.queryByRole('button', { name: 'Check' })).not.toBeInTheDocument();
    // One build at a time.
    expect(screen.getByRole('button', { name: 'Start building' })).toBeDisabled();
  });

  it('polls while a build runs and stops when it finishes', async () => {
    vi.useFakeTimers();
    const running = overview([
      space({}),
      candidate({ status: 'building', missing_chunks: 10, job: { id: 9, status: 'running', processed_items: 1, total_items: 11, error: null } }),
    ]);
    api.list.mockResolvedValue(running);
    const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    render(<EmbeddingSpacesCard />);
    await advance(0);
    expect(api.list).toHaveBeenCalledTimes(1);

    await advance(4000);
    expect(api.list).toHaveBeenCalledTimes(3);

    api.list.mockResolvedValue(
      overview([space({}), candidate({ status: 'building', job: { id: 9, status: 'done', processed_items: 11, total_items: 11, error: null } })]),
    );
    await advance(2000);
    const calls = api.list.mock.calls.length;
    await advance(10_000);
    expect(api.list).toHaveBeenCalledTimes(calls);
  });

  it('explains a stopped build and lets it be resumed', async () => {
    api.list.mockResolvedValue(
      overview([space({}), candidate({ status: 'failed', missing_chunks: 40, vector_count: 5732, last_error: '40 chunk(s) could not be embedded: model files missing' })]),
    );
    api.resume.mockResolvedValue(candidate({ status: 'building' }));
    render(<EmbeddingSpacesCard />);

    const item = within(await waitFor(() => row('sentence-transformers/all-MiniLM-L6-v2')));
    expect(item.getByRole('alert')).toHaveTextContent('Stopped: 40 chunk(s) could not be embedded: model files missing');
    expect(item.getByText(/40 of 5,772 passages still to do/)).toBeInTheDocument();

    fireEvent.click(item.getByRole('button', { name: 'Resume' }));

    await waitFor(() => expect(api.resume).toHaveBeenCalledWith(2));
    expect(await screen.findByText(/Resumed building/)).toBeInTheDocument();
  });

  it('shows a failed check in plain words and does not offer the switch', async () => {
    api.list.mockResolvedValue(
      overview([
        space({}),
        candidate({
          status: 'building',
          validation: {
            ok: false, space: MINILM, checked_at: '2026-11-12T10:00:00',
            checks: { coverage: { ok: false, missing: 3 }, dimensions: { ok: true }, retrieval: { ok: false } },
          },
        }),
      ]),
    );
    render(<EmbeddingSpacesCard />);

    const item = within(await waitFor(() => row('sentence-transformers/all-MiniLM-L6-v2')));
    expect(
      item.getByText('Check failed: every passage has a vector; search finds known passages. It cannot be switched to until this passes.'),
    ).toBeInTheDocument();
    expect(item.queryByRole('button', { name: /Switch to this model/ })).not.toBeInTheDocument();
  });

  it('checks a complete build and reports the result', async () => {
    api.list.mockResolvedValue(overview([space({}), candidate({ status: 'building' })]));
    api.validate.mockResolvedValue({ ok: true, space: MINILM, checked_at: '2026-11-12T10:00:00', checks: {} });
    render(<EmbeddingSpacesCard />);

    fireEvent.click(await screen.findByRole('button', { name: 'Check' }));

    await waitFor(() => expect(api.validate).toHaveBeenCalledWith(2));
    expect(await screen.findByText(/passed every check and is ready/)).toBeInTheDocument();
    expect(api.list).toHaveBeenCalledTimes(2); // refreshed afterwards
  });

  it('switches to a ready model after confirmation and says the old one is kept', async () => {
    api.list.mockResolvedValue(
      overview([
        space({}),
        candidate({ status: 'ready', validation: { ok: true, space: MINILM, checked_at: '2026-11-12T10:00:00', checks: { coverage: { ok: true }, retrieval: { ok: true } } } }),
      ]),
    );
    api.activate.mockResolvedValue(candidate({ status: 'active' }));
    render(<EmbeddingSpacesCard />);

    const item = within(await waitFor(() => row('sentence-transformers/all-MiniLM-L6-v2')));
    expect(item.getByText(/all 2 checks passed/)).toBeInTheDocument();
    fireEvent.click(item.getByRole('button', { name: 'Switch to this model' }));

    expect(await answer('Switch search')).toContain("The current model's vectors are kept");
    await waitFor(() => expect(api.activate).toHaveBeenCalledWith(2));
    expect(
      await screen.findByText('Search now uses sentence-transformers/all-MiniLM-L6-v2. The previous model is kept; you can switch back.'),
    ).toBeInTheDocument();
  });

  it('does nothing when the switch is not confirmed, and reports a refused switch', async () => {
    api.list.mockResolvedValue(overview([space({}), candidate({ status: 'ready' })]));
    render(<EmbeddingSpacesCard />);
    const button = await screen.findByRole('button', { name: 'Switch to this model' });

    fireEvent.click(button);
    await answer('Cancel');
    expect(api.activate).not.toHaveBeenCalled();

    api.activate.mockRejectedValue(new ApiError({ kind: 'http', status: 409, detail: '3 passage(s) have no vector yet', message: 'API 409: 3 passage(s) have no vector yet' }));
    fireEvent.click(button);
    await answer('Switch search');
    expect(await screen.findByText('Not done: 3 passage(s) have no vector yet')).toBeInTheDocument();
  });

  it('offers to switch back to the previous model only', async () => {
    api.list.mockResolvedValue(
      overview(
        [
          space({ status: 'retired' }),
          candidate({ status: 'active', previous_space_id: 1 }),
          space({ id: 3, space_key: 'hash:token-hash:384', provider: 'hash', model: 'token-hash', status: 'retired' }),
        ],
        { active: MINILM, active_id: 2, rollback_to: BGE },
      ),
    );
    api.rollback.mockResolvedValue({ active: BGE, retired: MINILM, caught_up_passages: 4, documents_flagged_for_embedding: 0 });
    render(<EmbeddingSpacesCard />);

    const back = await screen.findAllByRole('button', { name: 'Switch back to this model' });
    expect(back).toHaveLength(1);
    expect(within(row('BAAI/bge-small-en-v1.5')).getByRole('button', { name: 'Switch back to this model' })).toBe(back[0]);
    fireEvent.click(back[0]);
    await answer('Switch back');

    await waitFor(() => expect(api.rollback).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByText('Search uses BAAI/bge-small-en-v1.5 again. 4 passage(s) written since were added to it.'),
    ).toBeInTheDocument();
  });

  it('deletes a kept model only when its key is typed exactly', async () => {
    api.list.mockResolvedValue(
      overview([space({ status: 'retired' }), candidate({ status: 'active', previous_space_id: 1 })], {
        active: MINILM, active_id: 2, rollback_to: BGE,
      }),
    );
    api.purge.mockResolvedValue({ dry_run: false, space: BGE, status: 'retired', vectors: 5772, ends_rollback: true, deleted: 5772 });
    render(<EmbeddingSpacesCard />);
    const item = within(await waitFor(() => row('BAAI/bge-small-en-v1.5')));

    fireEvent.click(item.getByRole('button', { name: 'Delete vectors…' }));

    const input = item.getByLabelText(/This deletes 5,772 vectors of BAAI\/bge-small-en-v1.5 and nothing else/);
    expect(item.getByText(/You will no longer be able to switch back to it/)).toBeInTheDocument();
    const del = item.getByRole('button', { name: 'Delete' });
    expect(del).toBeDisabled();
    fireEvent.change(input, { target: { value: 'yes' } });
    expect(del).toBeDisabled();
    fireEvent.submit(input.closest('form') as HTMLFormElement);
    expect(api.purge).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: BGE } });
    expect(del).toBeEnabled();
    fireEvent.click(del);

    await waitFor(() => expect(api.purge).toHaveBeenCalledWith(1, BGE));
    expect(await screen.findByText('Deleted 5,772 vectors of BAAI/bge-small-en-v1.5. No note was changed.')).toBeInTheDocument();
  });

  it('never offers to delete the model in use or one being built', async () => {
    api.list.mockResolvedValue(overview([space({}), candidate({ status: 'building' })]));
    render(<EmbeddingSpacesCard />);
    await screen.findByText(/Search uses/);

    expect(screen.queryByRole('button', { name: 'Delete vectors…' })).not.toBeInTheDocument();
  });

  it('starts building a named model', async () => {
    api.list.mockResolvedValue(overview([space({})]));
    api.migrate.mockResolvedValue(candidate({ status: 'building' }));
    render(<EmbeddingSpacesCard />);
    const start = await screen.findByRole('button', { name: 'Start building' });
    expect(start).toBeDisabled(); // no model named yet

    fireEvent.change(screen.getByLabelText('Model name'), { target: { value: ' sentence-transformers/all-MiniLM-L6-v2 ' } });
    fireEvent.click(start);

    await waitFor(() =>
      expect(api.migrate).toHaveBeenCalledWith({ provider: 'fastembed', model: 'sentence-transformers/all-MiniLM-L6-v2' }),
    );
    expect(await screen.findByText(/Building sentence-transformers\/all-MiniLM-L6-v2 beside the model in use/)).toBeInTheDocument();
  });

  it('shows an error with retry when the list cannot be loaded', async () => {
    api.list.mockRejectedValueOnce(new ApiError({ kind: 'http', status: 400, detail: 'offline', message: 'API 400: offline' }));
    api.list.mockResolvedValue(overview([space({})]));
    render(<EmbeddingSpacesCard />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load embedding models");
    expect(alert).toHaveTextContent('offline');
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText(/Search uses/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
