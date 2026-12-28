import { useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Page } from '../app/Page';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { useDocumentTitle } from '../app/useRouteMeta';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Breadcrumb, Button, EmptyState, ErrorState, Skeleton, StatCard, TabPanel, Table, Tabs, useConfirm, type Column } from '../design/ui';
import { RefreshCw } from '../design/icons';
import { GapItemCard, GapItemDialog } from '../components/reading/GapItem';
import { PDFReader } from '../components/reading/PDFReader';
import { TopicRow } from '../components/reading/TopicRow';
import { BOOKS_KEY, pdfSizeError, uploadBookPdf } from '../hooks/useReading';
import { bookGapApi } from '../services/api';
import type { BookGapChapter, BookGapDashboard, BookGapItem, BookGapOverview, BookGapOverviewBook, BookGapTopic } from '../services/api';
import '../components/reading/reading.css';

const GAPS_KEY = [...BOOKS_KEY, 'gaps'] as const;
const SHELF_LINK = '/knowledge-base?tab=reading&view=gaps';

type Learn = 'learning' | 'learned' | 'mastered';
type DetailTab = 'topics' | 'gaps' | 'chapters';

const useOverview = () => useRequest<BookGapOverview>([...GAPS_KEY, 'overview'], () => bookGapApi.overview());

/** Re-running stage 1 replaces the topic rows on the server (verified in `analyze_toc`), which clears deep results. */
const reanalyseMessage = (n: number) =>
  `The table of contents is matched again and the topic list is replaced, so the deep analyses already run on ${n} topic${n === 1 ? '' : 's'} are cleared.`;

/** Book gaps: the shelf of books you can analyse (a view of the Reading tab) or one book's analysis (`/book-gaps/:bookId`). */
export const BookGapReader = () => {
  const { bookId } = useParams();
  return bookId ? <BookGapDetail bookId={Number(bookId)} /> : <BookGapShelf />;
};

/* ─────────────────────────────── shelf ─────────────────────────────── */

function BookGapShelf() {
  const navigate = useNavigate();
  const overview = useOverview();
  const confirm = useConfirm();
  const picker = useRef<HTMLInputElement | null>(null);
  const [analysingId, setAnalysingId] = useState<number | null>(null);
  const [sizeError, setSizeError] = useState<string | null>(null);

  const upload = useMutation((f: File) => uploadBookPdf(f), { invalidate: [GAPS_KEY], success: (b) => `Added “${b.title}”. Analysing its table of contents…`, error: 'Upload failed' });
  const analyze = useMutation((id: number) => bookGapApi.analyze(id), {
    invalidate: [GAPS_KEY],
    success: (r) => `Table of contents analysed: ${r.topics?.length ?? 0} topics compared against your Second Brain`,
    error: 'Analysis failed',
  });

  const onFile = async (file: File | undefined) => {
    if (picker.current) picker.current.value = '';
    if (!file) return;
    const tooBig = pdfSizeError(file);
    setSizeError(tooBig);
    if (tooBig) return;
    const up = await upload.mutate(file);
    if (!up.ok) return;
    setAnalysingId(up.data.id);
    await analyze.mutate(up.data.id);
    setAnalysingId(null);
    navigate(`/book-gaps/${up.data.id}`);
  };

  const run = async (b: BookGapOverviewBook, openAfter: boolean) => {
    if (b.analyzed && (b.deep_analyzed ?? 0) > 0) {
      const ok = await confirm({ title: `Re-analyse “${b.title}”?`, message: reanalyseMessage(b.deep_analyzed ?? 0), confirmLabel: 'Re-analyse', tone: 'danger' });
      if (!ok) return;
    }
    setAnalysingId(b.book_id);
    const r = await analyze.mutate(b.book_id);
    setAnalysingId(null);
    if (r.ok && openAfter) navigate(`/book-gaps/${b.book_id}`);
  };

  usePageActions(
    <>
      <Link className="ds-btn ds-btn-ghost ds-btn-md" to="/knowledge-base?tab=reading"><span className="ds-btn-label">Back to Reading</span></Link>
      <Button variant="primary" loading={upload.isPending} onClick={() => picker.current?.click()}>{upload.isPending ? 'Uploading…' : 'Upload PDF'}</Button>
    </>,
  );

  return (
    <div className="rd">
      <input ref={picker} type="file" accept=".pdf" className="ds-sr-only" tabIndex={-1} aria-label="PDF file to analyse" onChange={(e) => void onFile(e.target.files?.[0])} />
      <p className="rd-lead">
        Upload a book and Cortex reads its <strong>table of contents first</strong> (chapters, sections, subsections), then compares every topic with your Second Brain, so you see what you already know and what is missing. No AI is used for that first pass. A deep, per-topic comparison runs only when you click <strong>Analyze Knowledge Gap</strong>.
      </p>
      <div role="status" aria-live="polite">{sizeError && <p className="rd-error-text">{sizeError}</p>}</div>

      <PageState
        request={overview}
        what="your books"
        isEmpty={(d) => d.books.length === 0}
        skeleton={<div className="rd-grid"><Skeleton height="10rem" /><Skeleton height="10rem" /></div>}
        empty={{
          title: 'No books yet',
          description: 'Upload a PDF to compare its table of contents against your Second Brain.',
          action: <Button variant="primary" onClick={() => picker.current?.click()}>Upload a book</Button>,
        }}
      >
        {(data) => (
          <>
            <p className="rd-summary" role="status">
              <span><strong>{data.total_concepts}</strong> topics tracked across <strong>{data.books.length}</strong> {data.books.length === 1 ? 'book' : 'books'}</span>
              <span><strong>{data.learned_concepts}</strong> learned</span>
            </p>
            <ul className="rd-grid" aria-label="Books to analyse">
              {data.books.map((b) => {
                const coverage = b.analyzed ? Math.round(100 - b.recommended_pct) : 0;
                const busy = analysingId === b.book_id && analyze.isPending;
                return (
                  <li key={b.book_id} className="rd-card">
                    <div className="rd-card-head">
                      <h3 className="rd-title">{b.title}</h3>
                      {b.author && <p className="rd-author">{b.author}</p>}
                    </div>
                    {b.analyzed ? (
                      <>
                        <p className="rd-note">
                          {b.total_concepts} topics · {b.known} known · {b.partial} partial · {b.unknown} unknown
                          {b.needs_review ? ` · ${b.needs_review} to review` : ''}
                          {b.deep_analyzed ? ` · ${b.deep_analyzed} deep` : ''}
                        </p>
                        <div className="rd-progress">
                          <progress value={coverage} max={100} aria-label={`Second Brain coverage of ${b.title}`} />
                          <span className="rd-note">{coverage}% covered</span>
                        </div>
                        <p className="rd-note">
                          {b.recommended_pct > 0 ? `About ${Math.round(b.recommended_pct)}% of its pages need your attention.` : 'Everything this book covers is already in your Second Brain.'}
                        </p>
                        <div className="rd-card-actions">
                          <Link className="ds-btn ds-btn-primary ds-btn-sm" to={`/book-gaps/${b.book_id}`}><span className="ds-btn-label">View topics and gaps</span></Link>
                          <Button size="sm" variant="ghost" loading={busy} disabled={analyze.isPending} leadingIcon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void run(b, false)}>Re-analyse</Button>
                        </div>
                      </>
                    ) : (
                      <>
                        <p className="rd-note">Not analysed yet{b.file_url ? '.' : '. No PDF is attached to this book, so there is nothing to read.'}</p>
                        <div className="rd-card-actions">
                          <Button size="sm" variant="primary" loading={busy} disabled={!b.file_url || analyze.isPending} onClick={() => void run(b, true)}>
                            {busy ? 'Analysing…' : 'Start TOC analysis'}
                          </Button>
                          {b.file_url && <Link className="ds-btn ds-btn-ghost ds-btn-sm" to={`/book-gaps/${b.book_id}`}><span className="ds-btn-label">Open</span></Link>}
                        </div>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </PageState>
    </div>
  );
}

/* ─────────────────────────────── detail ─────────────────────────────── */

const CHAPTER_COLUMNS: Column<BookGapChapter>[] = [
  { id: 'chapter', header: 'Chapter', cell: (c) => <strong>{c.chapter}</strong> },
  { id: 'known', header: 'Known', numeric: true, width: '6rem', cell: (c) => c.known },
  { id: 'partial', header: 'Partial', numeric: true, width: '6rem', cell: (c) => c.partial },
  { id: 'unknown', header: 'Missing', numeric: true, width: '6rem', cell: (c) => c.unknown },
  { id: 'historical', header: 'Historical', numeric: true, width: '6rem', cell: (c) => c.historical },
];

function BookGapDetail({ bookId }: { bookId: number }) {
  const valid = Number.isFinite(bookId);
  const overview = useOverview();
  const book = overview.data?.books.find((b) => b.book_id === bookId) ?? null;
  const dashboardKey = [...GAPS_KEY, bookId, 'dashboard'] as const;
  const dashboard = useRequest<BookGapDashboard>(dashboardKey, () => bookGapApi.dashboard(bookId), { enabled: valid });
  const queue = useRequest<{ items: BookGapItem[] }>([...GAPS_KEY, bookId, 'queue'], () => bookGapApi.queue(bookId), { enabled: valid });
  const confirm = useConfirm();
  useDocumentTitle(book?.title);

  const [tab, setTab] = useState<DetailTab>('topics');
  const [selected, setSelected] = useState<BookGapItem | null>(null);
  const [pdf, setPdf] = useState<{ page: number | null } | null>(null);
  const [deepBusy, setDeepBusy] = useState<number | null>(null);
  const [addBusy, setAddBusy] = useState<number | null>(null);
  const [statusBusy, setStatusBusy] = useState<number | null>(null);
  const [added, setAdded] = useState<Set<number>>(new Set());

  const analyze = useMutation(() => bookGapApi.analyze(bookId), {
    invalidate: [GAPS_KEY],
    success: (r) => `Table of contents analysed: ${r.topics?.length ?? 0} topics compared against your Second Brain. Click “Analyze Knowledge Gap” on any topic for a deep comparison.`,
    error: 'Analysis failed',
  });
  // The marker is optimistic (a deep analysis is slow); a failure restores the previous list so the topic can be retried.
  const deep = useMutation((t: BookGapTopic) => bookGapApi.analyzeTopic(bookId, t.id), {
    invalidate: [GAPS_KEY],
    optimistic: {
      key: dashboardKey,
      update: (prev, t) => {
        const d = prev as BookGapDashboard;
        return { ...d, topics: (d.topics ?? []).map((x) => (x.id === (t as BookGapTopic).id ? { ...x, deep_status: 'ANALYZING' as const } : x)) };
      },
    },
    success: (updated) => {
      const missing = updated.deep_result?.missing?.length ?? 0;
      return missing > 0 ? `Deep analysis done: ${missing} sub-concept${missing === 1 ? '' : 's'} missing from your Second Brain` : 'Deep analysis done: no gaps found in this topic';
    },
    error: 'Deep analysis failed',
  });
  const addToBrain = useMutation((t: BookGapTopic) => bookGapApi.addTopicToBrain(bookId, t.id), {
    success: (r) => (r.created ? `Created “${r.document.title}” in your Second Brain. Open it to fill in what you learn.` : 'That topic already has a Second Brain study note'),
    error: "Couldn't add the topic to your Second Brain",
  });
  const setStatus = useMutation((v: { item: BookGapItem; to: Learn }) => bookGapApi.setStatus(bookId, v.item.id, v.to), {
    invalidate: [GAPS_KEY],
    success: (_r, v) => `Marked “${v.item.display_name}” as ${v.to}`,
    error: "Couldn't update the status",
  });

  const onAnalyze = async () => {
    const n = dashboard.data?.analysis?.deep_analyzed ?? 0;
    if (n > 0) {
      const ok = await confirm({ title: `Re-analyse “${book?.title ?? 'this book'}”?`, message: reanalyseMessage(n), confirmLabel: 'Re-analyse', tone: 'danger' });
      if (!ok) return;
    }
    await analyze.mutate();
  };
  const onDeep = async (t: BookGapTopic) => {
    setDeepBusy(t.id);
    await deep.mutate(t);
    setDeepBusy(null);
  };
  const onAdd = async (t: BookGapTopic) => {
    setAddBusy(t.id);
    const r = await addToBrain.mutate(t);
    setAddBusy(null);
    if (r.ok) setAdded((s) => new Set(s).add(t.id));
  };
  const onStatus = async (item: BookGapItem, to: Learn) => {
    setStatusBusy(item.id);
    const r = await setStatus.mutate({ item, to });
    setStatusBusy(null);
    if (r.ok) setSelected((cur) => (cur?.id === item.id ? r.data : cur));
  };

  const canOpenBook = !!book?.file_url;
  const openPage = (page: number | null) => {
    if (canOpenBook) setPdf({ page });
  };

  const breadcrumb = (
    <Breadcrumb items={[{ label: 'Second Brain', to: '/knowledge-base' }, { label: 'Reading', to: '/knowledge-base?tab=reading' }, { label: 'Book gaps', to: SHELF_LINK }, { label: book?.title ?? 'Book' }]} />
  );

  if (!valid || (overview.status === 'ready' && !book)) {
    return (
      <Page title="Book not found" breadcrumb={breadcrumb}>
        <EmptyState
          title="This book is not on your shelf"
          description="It may have been removed, or the link is out of date."
          action={<Link className="ds-btn ds-btn-primary ds-btn-md" to={SHELF_LINK}><span className="ds-btn-label">Back to your books</span></Link>}
        />
      </Page>
    );
  }

  const topics = dashboard.data?.topics ?? [];
  const chapters = dashboard.data?.chapters ?? [];
  const items = queue.data?.items ?? [];
  const roots = topics.filter((t) => t.level === 1 && !t.parent_title);
  const orphans = topics.filter((t) => t.level > 1 && !roots.some((r) => r.title === t.parent_title));
  const childrenOf = (title: string) => topics.filter((t) => t.parent_title === title);
  const row = (t: BookGapTopic) => (
    <TopicRow
      key={t.id}
      topic={t}
      canOpenBook={canOpenBook}
      busyAnalyze={deepBusy === t.id}
      busyAdd={addBusy === t.id}
      added={added.has(t.id)}
      onAnalyze={(x) => void onDeep(x)}
      onAddToBrain={(x) => void onAdd(x)}
      onOpenPage={openPage}
    />
  );
  const hasAnalysis = !!dashboard.data?.analysis;

  return (
    <Page
      title={book?.title ?? 'Book gaps'}
      description={book?.author ?? undefined}
      breadcrumb={breadcrumb}
      actions={
        <>
          {canOpenBook && <Button variant="secondary" onClick={() => openPage(null)}>Open PDF</Button>}
          <Button variant="primary" loading={analyze.isPending} disabled={!canOpenBook} leadingIcon={<RefreshCw size={16} aria-hidden="true" />} onClick={() => void onAnalyze()}>
            {analyze.isPending ? 'Analysing…' : hasAnalysis ? 'Re-analyse TOC' : 'Start TOC analysis'}
          </Button>
        </>
      }
    >
      <div className="rd">
        <PageState
          request={dashboard}
          what="the book analysis"
          isEmpty={() => false}
          skeleton={<div className="rd-stats"><Skeleton height="4rem" /><Skeleton height="4rem" /><Skeleton height="4rem" /></div>}
        >
          {(dash) =>
            !dash.analysis ? (
              <EmptyState
                title="Not analysed yet"
                description="Run the table-of-contents analysis to see which topics you already know and which are missing from your Second Brain."
                action={<Button variant="primary" disabled={!canOpenBook} loading={analyze.isPending} onClick={() => void onAnalyze()}>Start TOC analysis</Button>}
              />
            ) : (
              <>
                <div className="rd-stats">
                  <StatCard label="Topics in TOC" value={dash.analysis.total_concepts} hint={`${dash.analysis.chapters} chapters`} />
                  <StatCard label="Already known" value={dash.analysis.known} />
                  <StatCard label="Partially known" value={dash.analysis.partial} />
                  <StatCard label="Missing" value={dash.analysis.unknown} />
                  <StatCard label="Needs review" value={dash.analysis.needs_review ?? 0} hint="low-confidence match" />
                  <StatCard label="Deep analysed" value={dash.analysis.deep_analyzed ?? 0} hint="topics" />
                </div>
                <p className="rd-note">
                  The first pass matched the book&apos;s headings against your Second Brain; no AI was used. A deep comparison of a topic&apos;s content (Analyze Knowledge Gap) uses your AI provider and only runs when you ask.
                </p>

                <Tabs
                  label="Book analysis sections"
                  value={tab}
                  onChange={(id) => setTab(id as DetailTab)}
                  items={[{ id: 'topics', label: 'Topics', count: topics.length }, { id: 'gaps', label: 'Deep gaps', count: items.length }, { id: 'chapters', label: 'Chapters', count: chapters.length }]}
                >
                  <TabPanel id="topics" className="rd-panel">
                    {topics.length === 0 ? (
                      <EmptyState compact title="No topics extracted" description="Re-analyse the table of contents, or upload a book with extractable headings." />
                    ) : (
                      <ul className="rd-topics" aria-label="Topics">
                        {roots.flatMap((r) => [row(r), ...childrenOf(r.title).map(row)])}
                        {orphans.map(row)}
                      </ul>
                    )}
                  </TabPanel>
                  <TabPanel id="gaps" className="rd-panel">
                    {queue.status === 'error' ? (
                      <ErrorState compact title="Couldn't load the deep gaps" message={queue.error?.userMessage} onRetry={queue.reload} />
                    ) : items.length === 0 ? (
                      <EmptyState compact title="No deep gaps yet" description="Run Analyze Knowledge Gap on a topic to find sub-concepts missing from your Second Brain. They appear here with page evidence." />
                    ) : (
                      <>
                        <p className="rd-note">{items.length} missing sub-concept{items.length === 1 ? '' : 's'} found by deep analysis, in priority order. Each one is something concrete to capture in your Second Brain.</p>
                        <ul className="rd-topics" aria-label="Deep gaps">
                          {items.map((it) => (
                            <GapItemCard key={it.id} item={it} canOpenBook={canOpenBook} busy={statusBusy === it.id} onOpen={(i) => openPage(i.page_start ?? null)} onSelect={setSelected} onSetStatus={(i, s) => void onStatus(i, s)} />
                          ))}
                        </ul>
                      </>
                    )}
                  </TabPanel>
                  <TabPanel id="chapters" className="rd-panel">
                    <Table caption="Topics per chapter" columns={CHAPTER_COLUMNS} rows={chapters} rowKey={(c) => c.chapter} empty={<EmptyState compact title="No chapters detected" />} />
                  </TabPanel>
                </Tabs>
              </>
            )
          }
        </PageState>
      </div>

      {selected && (
        <GapItemDialog item={selected} canOpenBook={canOpenBook} busy={statusBusy === selected.id} onClose={() => setSelected(null)} onOpen={(i) => openPage(i.page_start ?? null)} onSetStatus={(i, s) => void onStatus(i, s)} />
      )}
      {pdf && book?.file_url && <PDFReader url={book.file_url} title={book.title} initialPage={pdf.page} onClose={() => setPdf(null)} />}
    </Page>
  );
}
