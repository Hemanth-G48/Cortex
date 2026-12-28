import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { Button, Dialog, Field, Input, Pagination, Select, Skeleton, StatCard, useConfirm } from '../design/ui';
import { Plus, RefreshCw } from '../design/icons';
import { BookCard } from '../components/reading/BookCard';
import { CATEGORY_LABEL } from '../components/reading/bookGapMeta';
import { PDFReader } from '../components/reading/PDFReader';
import { ReadingInsights } from '../components/reading/ReadingInsights';
import { BOOK_MAX_MB, BOOK_PAGE_SIZE, BOOKS_KEY, pdfSizeError, uploadBookPdf, useBookInsights, useBooks, type BookFilter } from '../hooks/useReading';
import { bookApi, type Book, type BookCategory } from '../services/api';
import '../components/reading/reading.css';

const FILTERS: { id: BookFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'reading', label: 'Reading' },
  { id: 'finished', label: 'Finished' },
  { id: 'want', label: 'Want to read' },
];

const parseFilter = (v: string | null): BookFilter => (FILTERS.some((f) => f.id === v) ? (v as BookFilter) : 'all');

/** Put a removed book back (Undo). The server's create takes no file or cover, so those go in a second call. */
async function restoreBook(b: Book): Promise<Book> {
  const created = await bookApi.create({ title: b.title, author: b.author, category: b.category });
  return b.file_url || b.cover_url ? bookApi.update(created.id, { file_url: b.file_url, cover_url: b.cover_url }) : created;
}

/** Reading tab of the Second Brain hub (header-less): your shelf, status changes, PDF reader, and the way into Book gaps. */
export const Reading = () => {
  const [params, setParams] = useSearchParams();
  const filter = parseFilter(params.get('status'));
  const page = Math.max(1, Number(params.get('page')) || 1);
  const books = useBooks(filter, page);
  const insights = useBookInsights();
  const confirm = useConfirm();

  const [dialog, setDialog] = useState<'add' | 'upload' | null>(null);
  const [pdf, setPdf] = useState<Book | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const setQuery = (patch: Record<string, string | null>) =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) n.delete(k);
        else n.set(k, v);
      }
      return n;
    });

  // Payloads are written out at the call so the API contract audit can read the keys sent.
  const move = useMutation((v: { book: Book; to: BookCategory }) => bookApi.update(v.book.id, { category: v.to }), {
    invalidate: [BOOKS_KEY],
    success: (_r, v) => `“${v.book.title}” moved to ${CATEGORY_LABEL[v.to]}`,
    error: "Couldn't update the book",
    undo: (_r, v) => bookApi.update(v.book.id, { category: v.book.category }),
  });
  const remove = useMutation((b: Book) => bookApi.remove(b.id), {
    invalidate: [BOOKS_KEY],
    success: (_r, b) => `Removed “${b.title}”`,
    error: "Couldn't remove the book",
    undo: (_r, b) => restoreBook(b),
  });

  const onMove = async (book: Book, to: BookCategory) => {
    setBusyId(book.id);
    await move.mutate({ book, to });
    setBusyId(null);
  };
  const onRemove = async (book: Book) => {
    const ok = await confirm({
      title: `Remove “${book.title}”?`,
      message: book.file_url ? 'The book leaves your shelf. Its uploaded PDF is not deleted from disk. You can undo right after.' : 'The book leaves your shelf. You can undo right after.',
      confirmLabel: 'Remove',
      tone: 'danger',
    });
    if (!ok) return;
    setBusyId(book.id);
    await remove.mutate(book);
    setBusyId(null);
  };

  usePageActions(
    <>
      <Link className="ds-btn ds-btn-ghost ds-btn-md" to="/knowledge-base?tab=reading&view=gaps">
        <span className="ds-btn-label">Book gaps</span>
      </Link>
      <Button variant="secondary" onClick={() => setDialog('upload')}>Upload PDF</Button>
      <Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={() => setDialog('add')}>Add book</Button>
    </>,
  );

  const counts = insights.data
    ? { all: insights.data.total, reading: insights.data.reading, finished: insights.data.finished, want: insights.data.want }
    : null;

  return (
    <div className="rd">
      {insights.status === 'error' ? (
        <p className="rd-note" role="status">
          Couldn&apos;t load your reading totals. <button type="button" className="app-link-button" onClick={insights.reload}>Retry</button>
        </p>
      ) : insights.data ? (
        <ReadingInsights insights={insights.data} />
      ) : (
        <div className="rd-stats" aria-busy="true">
          {['Books', 'Reading', 'Finished', 'Want to read', 'Completion'].map((l) => <StatCard key={l} label={l} value="" loading />)}
        </div>
      )}

      <div className="rd-toolbar" role="group" aria-label="Filter by status">
        {FILTERS.map((f) => (
          <Button
            key={f.id}
            size="sm"
            variant={filter === f.id ? 'primary' : 'ghost'}
            aria-pressed={filter === f.id}
            onClick={() => setQuery({ status: f.id === 'all' ? null : f.id, page: null })}
          >
            {counts ? `${f.label} ${counts[f.id]}` : f.label}
          </Button>
        ))}
      </div>

      <PageState
        request={books}
        what="books"
        isEmpty={(d) => d.items.length === 0}
        skeleton={<div className="rd-grid"><Skeleton height="9rem" /><Skeleton height="9rem" /><Skeleton height="9rem" /></div>}
        empty={{
          title: filter === 'all' ? 'No books yet' : `No books in “${FILTERS.find((f) => f.id === filter)?.label}”`,
          description: filter === 'all' ? 'Add a book or upload a PDF to start your shelf.' : 'Change the filter, or add a book to this shelf.',
          action: filter === 'all'
            ? <Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={() => setDialog('add')}>Add book</Button>
            : <Button variant="secondary" onClick={() => setQuery({ status: null, page: null })}>Show all books</Button>,
        }}
      >
        {(data) => (
          <>
            <ul className="rd-grid" aria-label="Books">
              {data.items.map((b) => (
                <BookCard key={b.id} book={b} busy={busyId === b.id} onOpen={setPdf} onMove={(bk, to) => void onMove(bk, to)} onRemove={(bk) => void onRemove(bk)} />
              ))}
            </ul>
            <Pagination
              page={data.page}
              pageCount={Math.max(1, Math.ceil(data.total / BOOK_PAGE_SIZE))}
              onPageChange={(p) => setQuery({ page: p === 1 ? null : String(p) })}
              summary={`Showing ${(data.page - 1) * BOOK_PAGE_SIZE + 1}–${(data.page - 1) * BOOK_PAGE_SIZE + data.items.length} of ${data.total}`}
            />
          </>
        )}
      </PageState>

      {dialog === 'add' && <AddBookDialog onClose={() => setDialog(null)} />}
      {dialog === 'upload' && <UploadDialog onClose={() => setDialog(null)} />}
      {pdf?.file_url && <PDFReader url={pdf.file_url} title={pdf.title} onClose={() => setPdf(null)} />}
    </div>
  );
};

function AddBookDialog({ onClose }: { onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [category, setCategory] = useState<BookCategory>('reading');
  const [touched, setTouched] = useState(false);
  const add = useMutation(
    (v: { title: string; author: string | null; category: BookCategory }) => bookApi.create({ title: v.title, author: v.author, category: v.category }),
    { invalidate: [BOOKS_KEY], success: (b) => `Added “${b.title}”`, error: "Couldn't add the book" },
  );

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!title.trim()) return;
    const r = await add.mutate({ title: title.trim(), author: author.trim() || null, category });
    if (r.ok) onClose();
  };

  return (
    <Dialog
      open
      title="Add book"
      onClose={onClose}
      busy={add.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={add.isPending}>Cancel</Button>
          <Button variant="primary" type="submit" form="rd-add-form" loading={add.isPending}>Add book</Button>
        </>
      }
    >
      <form id="rd-add-form" className="rd-form" onSubmit={(e) => void submit(e)} noValidate>
        <Field label="Title" required error={touched && !title.trim() ? 'Give the book a title.' : undefined}>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Book title" autoFocus />
        </Field>
        <Field label="Author">
          <Input value={author} onChange={(e) => setAuthor(e.target.value)} placeholder="Author name" />
        </Field>
        <Field label="Shelf">
          <Select value={category} onChange={(e) => setCategory(e.target.value as BookCategory)}>
            <option value="reading">Reading</option>
            <option value="finished">Finished</option>
            <option value="want">Want to read</option>
          </Select>
        </Field>
      </form>
    </Dialog>
  );
}

function UploadDialog({ onClose }: { onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const upload = useMutation((f: File) => uploadBookPdf(f), {
    invalidate: [BOOKS_KEY],
    success: (b) => `Added “${b.title}” from the PDF`,
    error: 'Upload failed',
  });

  const choose = (f: File | null) => {
    const tooBig = f ? pdfSizeError(f) : null;
    setProblem(tooBig);
    setFile(tooBig ? null : f);
  };
  const submit = async () => {
    if (!file) return;
    const r = await upload.mutate(file);
    if (r.ok) onClose();
  };

  return (
    <Dialog
      open
      title="Upload PDF"
      description={`Pick a PDF (up to ${BOOK_MAX_MB} MB). It is added to your shelf as a new book you can read here and analyse for gaps.`}
      onClose={onClose}
      busy={upload.isPending}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={upload.isPending}>Cancel</Button>
          <Button variant="primary" disabled={!file} loading={upload.isPending} onClick={() => void submit()}>
            {upload.isPending ? 'Uploading…' : 'Upload'}
          </Button>
        </>
      }
    >
      <Field label="PDF file to upload" error={problem ?? undefined}>
        <Input type="file" accept=".pdf" disabled={upload.isPending} onChange={(e) => choose(e.target.files?.[0] ?? null)} />
      </Field>
      {upload.isPending && <p className="rd-note" role="status"><RefreshCw size={14} aria-hidden="true" /> Uploading and adding the book…</p>}
    </Dialog>
  );
}
