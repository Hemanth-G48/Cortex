import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import { QuestionImportModal } from '../components/shared/practice/QuestionImportModal';
import { endpoints } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: {
      practice: {
        import: {
          templateUrl: '/api/kb/practice/import/template',
          preview: vi.fn(),
          commit: vi.fn(),
        },
      },
    },
  },
}));

const importApi = endpoints.kb.practice.import;
const previewMock = vi.mocked(importApi.preview);
const commitMock = vi.mocked(importApi.commit);
const validPreview = { rows: 1, valid: 1, invalid: 0, duplicates: 0, errors: [], preview: [] };
const validCommit = { batch_id: 1, created: 1, skipped: 0, error_count: 0, errors: [], replayed: false };

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};

const chooseFile = () => {
  const file = new File(['question\nQ\n'], 'bank.csv', { type: 'text/csv' });
  fireEvent.change(screen.getByLabelText('Question file'), { target: { files: [file] } });
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('QuestionImportModal: Escape while busy', () => {
  it('does not close while the preview upload is in flight', async () => {
    const onClose = vi.fn();
    const pending = deferred<typeof validPreview>();
    previewMock.mockReturnValue(pending.promise);
    render(<QuestionImportModal topicId={7} onImported={() => {}} onClose={onClose} />);

    chooseFile();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => pending.resolve(validPreview));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does not close while the commit is in flight, and closes once it has finished', async () => {
    const onClose = vi.fn();
    const pending = deferred<typeof validCommit>();
    previewMock.mockResolvedValue(validPreview);
    commitMock.mockReturnValue(pending.promise);
    render(<QuestionImportModal topicId={7} onImported={() => {}} onClose={onClose} />);

    chooseFile();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Import 1 question' }));
    await waitFor(() => expect(importApi.commit).toHaveBeenCalledTimes(1));

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => pending.resolve(validCommit));
    expect(await screen.findByText(/Added 1, skipped 0\./)).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
