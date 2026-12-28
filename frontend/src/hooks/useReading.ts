import { ApiError } from '../data/errors';
import { useRequest } from '../data/useRequest';
import { bookApi, type Book, type BookCategory } from '../services/api';

/** Matches the backend BOOK_MAX_UPLOAD_MB default (configurable via env). */
export const BOOK_MAX_MB = 100;
/** Books per page on the shelf. The server caps `page_size` at 100. */
export const BOOK_PAGE_SIZE = 24;

/** Cache key prefix of every reading request: `invalidate([BOOKS_KEY])` refreshes the shelf and the insights. */
export const BOOKS_KEY = ['books'] as const;

export type BookFilter = 'all' | BookCategory;

/** One page of the shelf, optionally narrowed to a category. Keeps the previous page on screen while the next loads. */
export const useBooks = (filter: BookFilter, page: number) =>
  useRequest(
    ['books', 'list', filter, page],
    () => bookApi.list({ category: filter === 'all' ? undefined : filter, page, page_size: BOOK_PAGE_SIZE }),
    { keepPreviousData: true },
  );

export const useBookInsights = () => useRequest(['books', 'insights'], () => bookApi.insights());

/**
 * Upload a PDF and add it to the shelf as a new book titled after the file. The upload and the two
 * book calls are separate requests on the server, so a failure part-way reports the step that failed.
 */
export async function uploadBookPdf(file: File): Promise<Book> {
  const { url } = await bookApi.uploadFile(file).catch((e: unknown) => {
    // uploadFile throws a plain Error carrying the server's sentence ("Upload failed: …"); typed here so
    // the mutation toast shows it instead of the generic network text. CR-F2-2 asks core to throw ApiError.
    throw e instanceof Error && /^Upload/.test(e.message)
      ? new ApiError({ kind: 'http', status: 400, detail: e.message, method: 'POST', message: e.message })
      : e;
  });
  const created = await bookApi.create({ title: file.name.replace(/\.pdf$/i, '') || 'Untitled book', category: 'reading' });
  return bookApi.update(created.id, { file_url: url });
}

/** Client-side size check before the upload, with the sentence to show; null when the file is fine. */
export const pdfSizeError = (file: File): string | null =>
  file.size > BOOK_MAX_MB * 1024 * 1024 ? `That file is too large (the limit is ${BOOK_MAX_MB} MB).` : null;
