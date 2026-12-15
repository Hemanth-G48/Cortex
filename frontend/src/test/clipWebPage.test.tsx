/**
 * Feature 5 — Clip Web Page modal: URL validation, preview rendering,
 * confirm/cancel, duplicate and error states. The clip API module is mocked
 * directly (the modal imports it directly, not through services/api.ts).
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  ClipWebPageModal,
  validateClipUrl,
} from '../components/kb/library/LibraryModals';

const clip = vi.hoisted(() => ({ preview: vi.fn(), confirm: vi.fn() }));

vi.mock('../services/api/endpoints/clip', () => ({
  clipApi: { preview: clip.preview, confirm: clip.confirm },
}));

const PREVIEW = {
  title: 'Test Article',
  source_url: 'https://example.com/article',
  canonical_url: null as string | null,
  retrieved_at: '2026-12-15T10:00:00Z',
  content: '# Test Article\n\nFull markdown content that will be saved.',
  content_preview: 'Preview text that should be displayed to the user.',
  length: 12345,
  language: 'en',
  warnings: [] as string[],
  duplicate_of_id: null as number | null,
};

const renderModal = () => {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  const flash = vi.fn();
  render(<ClipWebPageModal onClose={onClose} onSaved={onSaved} flash={flash} />);
  return { onClose, onSaved, flash };
};

const enterUrl = (value: string) => {
  fireEvent.change(screen.getByLabelText('Page URL'), { target: { value } });
};

const clickPreview = () => fireEvent.click(screen.getByRole('button', { name: 'Preview' }));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('validateClipUrl', () => {
  it('accepts http and https URLs and rejects anything else', () => {
    expect(validateClipUrl('https://example.com/a')).toBeNull();
    expect(validateClipUrl('http://example.com:8080/a')).toBeNull();
    expect(validateClipUrl('')).toMatch(/Enter a URL/);
    expect(validateClipUrl('not a url')).toMatch(/complete http/);
    expect(validateClipUrl('ftp://example.com/a')).toMatch(/Only http:\/\/ and https:\/\//);
    expect(validateClipUrl('javascript:alert(1)')).toMatch(/Only http/);
  });
});

describe('ClipWebPageModal', () => {
  it('shows a validation message for an invalid URL without calling the API', async () => {
    renderModal();
    enterUrl('not a url');
    clickPreview();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Enter a complete http:// or https:// URL.');
    expect(clip.preview).not.toHaveBeenCalled();
  });

  it('shows a scheme validation message for file/ftp/javascript URLs', async () => {
    renderModal();
    enterUrl('ftp://example.com/file');
    clickPreview();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Only http:// and https:// pages can be clipped.',
    );
    expect(clip.preview).not.toHaveBeenCalled();
  });

  it('renders the preview panel returned by the API', async () => {
    clip.preview.mockResolvedValue(PREVIEW);
    renderModal();
    enterUrl('https://example.com/article');
    clickPreview();

    expect(await screen.findByText('Test Article')).toBeInTheDocument();
    expect(screen.getByText('Preview text that should be displayed to the user.')).toBeInTheDocument();
    expect(screen.getByText(/12,345 characters/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'https://example.com/article' });
    expect(link).toHaveAttribute('href', 'https://example.com/article');
    expect(screen.getByRole('button', { name: 'Confirm & Save' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(clip.preview).toHaveBeenCalledWith('https://example.com/article');
  });

  it('shows warnings from the preview', async () => {
    clip.preview.mockResolvedValue({
      ...PREVIEW,
      duplicate_of_id: 7,
      warnings: ['This page is already in your library as document #7.'],
    });
    renderModal();
    enterUrl('https://example.com/article');
    clickPreview();
    expect(
      await screen.findByText('This page is already in your library as document #7.'),
    ).toBeInTheDocument();
  });

  it('confirms the previewed content and closes after saving', async () => {
    clip.preview.mockResolvedValue(PREVIEW);
    clip.confirm.mockResolvedValue({
      document: { id: 12, title: 'Test Article' },
      deduped: false,
      duplicate_of_id: null,
      duplicate_reason: null,
      warnings: [],
    });
    const { onClose, onSaved, flash } = renderModal();
    enterUrl('https://example.com/article');
    clickPreview();
    await screen.findByText('Test Article');

    fireEvent.click(screen.getByRole('button', { name: 'Confirm & Save' }));

    await waitFor(() => expect(clip.confirm).toHaveBeenCalledTimes(1));
    expect(clip.confirm).toHaveBeenCalledWith({
      source_url: 'https://example.com/article',
      canonical_url: null,
      title: 'Test Article',
      content: PREVIEW.content,
      retrieved_at: '2026-12-15T10:00:00Z',
      language: 'en',
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(flash).toHaveBeenCalledWith(expect.stringContaining('Clipped “Test Article”'));
  });

  it('cancelling the preview closes without confirming', async () => {
    clip.preview.mockResolvedValue(PREVIEW);
    const { onClose } = renderModal();
    enterUrl('https://example.com/article');
    clickPreview();
    await screen.findByText('Test Article');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(clip.confirm).not.toHaveBeenCalled();
  });

  it('reports a duplicate result instead of saving a second time', async () => {
    clip.preview.mockResolvedValue(PREVIEW);
    clip.confirm.mockResolvedValue({
      document: null,
      deduped: true,
      duplicate_of_id: 7,
      duplicate_reason: 'url',
      warnings: [],
    });
    const { onClose, onSaved, flash } = renderModal();
    enterUrl('https://example.com/article');
    clickPreview();
    await screen.findByText('Test Article');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & Save' }));

    await waitFor(() =>
      expect(flash).toHaveBeenCalledWith(
        'Duplicate detected — linked to document #7 (not saved again)',
      ),
    );
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows an API error from preview in an alert and keeps the dialog open', async () => {
    clip.preview.mockRejectedValue(new Error('API 403: That destination is not allowed.'));
    const { onClose } = renderModal();
    enterUrl('http://localhost/admin');
    clickPreview();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That destination is not allowed.',
    );
    expect(screen.queryByRole('button', { name: 'Confirm & Save' })).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows an API error from confirm without closing', async () => {
    clip.preview.mockResolvedValue(PREVIEW);
    clip.confirm.mockRejectedValue(new Error('API 502: The page could not be saved.'));
    const { onClose } = renderModal();
    enterUrl('https://example.com/article');
    clickPreview();
    await screen.findByText('Test Article');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & Save' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The page could not be saved.',
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it('disables the actions while previewing', async () => {
    let resolvePreview!: (value: typeof PREVIEW) => void;
    clip.preview.mockReturnValue(
      new Promise((resolve) => {
        resolvePreview = resolve;
      }),
    );
    renderModal();
    enterUrl('https://example.com/article');
    clickPreview();

    expect(screen.getByRole('button', { name: 'Fetching…' })).toBeDisabled();
    expect(screen.getByText('Fetching and extracting the page…')).toBeInTheDocument();

    resolvePreview(PREVIEW);
    expect(await screen.findByText('Test Article')).toBeInTheDocument();
  });
});
