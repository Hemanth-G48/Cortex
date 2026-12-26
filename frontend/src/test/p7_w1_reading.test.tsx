import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Reading } from '../pages/Reading';
import { bookApi } from '../services/api';

vi.mock('../services/api', () => ({
  endpoints: { login: vi.fn().mockResolvedValue({ user: null }) },
  bookApi: {
    list: vi.fn(),
    create: vi.fn().mockResolvedValue({ id: 9 }),
    update: vi.fn(),
    remove: vi.fn().mockResolvedValue({ ok: true }),
    uploadFile: vi.fn().mockResolvedValue({ url: '/uploads/x.pdf', filename: 'x.pdf' }),
    insights: vi.fn().mockResolvedValue({ total: 1, finished: 0, reading: 1, want: 0, completion_pct: 0, per_author: {} }),
  },
}));

const books = [
  { id: 1, title: 'The Pragmatic Programmer', author: 'David Thomas', category: 'reading', cover_url: null, file_url: 'https://example.com/p.pdf', created_at: '2026-08-01T00:00:00' },
];

describe('FN-18 Reading status and upload', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(bookApi.list).mockResolvedValue({ items: books, total: 1, page: 1, page_size: 20 } as never);
  });

  it('p7_reading_status_failure_visible', async () => {
    vi.mocked(bookApi.update).mockRejectedValueOnce(new Error('500'));
    render(<Reading />);

    fireEvent.click(await screen.findByRole('button', { name: 'Read' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not update this book/);
  });

  // F-11: the bare file input in the upload modal had no accessible name.
  it('p7_h2_upload_file_input_has_accessible_name', async () => {
    render(<Reading />);
    fireEvent.click(await screen.findByRole('button', { name: /New Upload/ }));
    expect(screen.getByLabelText('PDF file to upload')).toBeTruthy();
  });

  it('p7_reading_upload_button_enabled_with_file', async () => {
    render(<Reading />);
    fireEvent.click(await screen.findByRole('button', { name: /New Upload/ }));

    const uploadBtn = screen.getByRole('button', { name: 'Upload' });
    expect(uploadBtn).toBeDisabled();

    // The Modal renders through a portal to document.body (F-01), so query the document, not the container.
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['%PDF'], 'essay.pdf', { type: 'application/pdf' });
    fireEvent.change(input, { target: { files: [file] } });

    expect(screen.getByRole('button', { name: 'Upload' })).toBeEnabled();
    // Choosing a file does not upload it by itself.
    expect(bookApi.uploadFile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
    await waitFor(() => expect(bookApi.uploadFile).toHaveBeenCalledWith(file));
    await waitFor(() => expect(bookApi.update).toHaveBeenCalledWith(9, { file_url: '/uploads/x.pdf' }));
  });
});
