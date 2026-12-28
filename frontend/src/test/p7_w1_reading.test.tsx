import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderSb } from './renderSecondBrain';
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

  // F2: "Read" now opens the PDF (the old one only re-set the same category), so the status move is
  // "Mark finished". A failed move is reported in an error toast with the server message and a Retry.
  it('p7_reading_status_failure_visible', async () => {
    vi.mocked(bookApi.update).mockRejectedValueOnce(new Error('500'));
    renderSb(<Reading />, 'reading');

    fireEvent.click(await screen.findByRole('button', { name: 'Mark finished: The Pragmatic Programmer' }));

    expect(await screen.findByText(/Couldn't update the book/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('moves a book to another shelf and offers Undo', async () => {
    vi.mocked(bookApi.update).mockResolvedValue({ ...books[0], category: 'finished' } as never);
    renderSb(<Reading />, 'reading');

    fireEvent.click(await screen.findByRole('button', { name: 'Mark finished: The Pragmatic Programmer' }));

    await waitFor(() => expect(bookApi.update).toHaveBeenCalledWith(1, { category: 'finished' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(bookApi.update).toHaveBeenLastCalledWith(1, { category: 'reading' }));
  });

  it('removes a book only after confirmation and restores it on Undo', async () => {
    renderSb(<Reading />, 'reading');

    fireEvent.click(await screen.findByRole('button', { name: 'Remove The Pragmatic Programmer' }));
    expect(bookApi.remove).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(bookApi.remove).toHaveBeenCalledWith(1));

    vi.mocked(bookApi.create).mockResolvedValueOnce({ id: 11 } as never);
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(bookApi.create).toHaveBeenCalledWith({ title: 'The Pragmatic Programmer', author: 'David Thomas', category: 'reading' }));
    await waitFor(() => expect(bookApi.update).toHaveBeenCalledWith(11, { file_url: 'https://example.com/p.pdf', cover_url: null }));
  });

  // F-11: the bare file input in the upload modal had no accessible name.
  it('p7_h2_upload_file_input_has_accessible_name', async () => {
    renderSb(<Reading />, 'reading');
    fireEvent.click(await screen.findByRole('button', { name: 'Upload PDF' }));
    expect(screen.getByLabelText('PDF file to upload')).toBeTruthy();
  });

  it('p7_reading_upload_button_enabled_with_file', async () => {
    renderSb(<Reading />, 'reading');
    fireEvent.click(await screen.findByRole('button', { name: 'Upload PDF' }));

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
