import { useState } from 'react';
import { Badge, Button, Drawer, SectionHeader, TabPanel, Tabs } from '../../../design/ui';
import { PageState } from '../../../app/PageState';
import { ExplainPanel } from '../ExplainPanel';
import { MindMapView } from '../MindMapView';
import { NoteActions } from '../NoteActions';
import { QualityPanel } from '../QualityPanel';
import { SummaryPanel } from '../SummaryPanel';
import type { KbChunk, KbDiffResponse, KbDocument, KbVersion } from '../../../services/api';
import { useKbDocumentDetail, type DocumentTab } from '../../../hooks/kb/useKbDocumentDetail';
import type { Flash } from '../../../hooks/kb/useNotice';
import { DocumentTagsEditor } from './DocumentTagsEditor';
import { CitationsPanel, ConnectSuggestions, LinksPanel } from './DocumentLinksPanel';
import { formatDateTime } from './format';
import { stripFrontMatter } from '../../../utils/frontMatter';
import '../secondBrain.css';

const CHUNKS_SHOWN = 30;
const VERSIONS_SHOWN = 6;

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'content', label: 'Content' },
  { id: 'connections', label: 'Connections' },
  { id: 'insights', label: 'Insights' },
];

function DocumentHeader({ doc }: { doc: KbDocument }) {
  const tags = doc.metadata?.tags ?? [];
  return (
    <div className="sb-stack-tight">
      <p className="sb-meta">
        {doc.doc_type.toUpperCase()} · {doc.char_count.toLocaleString()} chars
        {doc.frontmatter?.title ? ` · front matter title: ${String(doc.frontmatter.title)}` : ''}
        {doc.content_hash ? ` · hash ${doc.content_hash.slice(0, 10)}…` : ''}
      </p>

      {doc.source_url && (
        <p className="sb-meta sb-wrap">
          <a className="sb-link" href={doc.source_url} target="_blank" rel="noopener noreferrer">{doc.source_url}</a>
          {doc.metadata?.retrieved_at ? ` · retrieved ${doc.metadata.retrieved_at}` : ''}
        </p>
      )}

      {tags.length > 0 && (
        <div className="sb-chip-row" aria-label="Tags in the front matter">
          {tags.map((t) => <Badge key={t} tone="primary" icon={false}>#{t}</Badge>)}
        </div>
      )}

      {doc.metadata?.arxiv_id && (
        <div className="sb-callout">
          <strong>arXiv:{doc.metadata.arxiv_id}</strong>
          {doc.metadata.authors?.length ? <div className="sb-secondary">{doc.metadata.authors.join(', ')}</div> : null}
          {doc.metadata.abstract ? (
            <div>
              {doc.metadata.abstract.slice(0, 280)}
              {doc.metadata.abstract.length > 280 ? '…' : ''}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

export function ChunksList({ chunks }: { chunks: KbChunk[] }) {
  // F-04: a chunk that is only front matter has no body to show, so it is left out (count included).
  const bodies = chunks
    .map((c) => ({ c, text: stripFrontMatter(c.content) }))
    .filter((x) => x.text !== '');
  return (
    <section className="sb-stack-tight" aria-label="Chunks">
      <SectionHeader level={3} title={`Chunks (${bodies.length})`} />
      <div tabIndex={0} role="group" aria-label="Chunk list" className="sb-scroll">
        {bodies.slice(0, CHUNKS_SHOWN).map(({ c, text }) => (
          <div key={c.id} className="sb-chunk">
            <div className="sb-meta">
              #{c.seq} {c.heading_path ?? '—'} · {c.token_estimate} tok · {c.char_start}–{c.char_end}
            </div>
            <div>
              {text.slice(0, 160)}
              {text.length > 160 ? '…' : ''}
            </div>
          </div>
        ))}
        {bodies.length > CHUNKS_SHOWN && <span className="sb-meta">… and {bodies.length - CHUNKS_SHOWN} more</span>}
      </div>
    </section>
  );
}

interface VersionsListProps {
  versions: KbVersion[];
  diff: KbDiffResponse | null;
  onRestore: (versionId: number) => void;
  onDiff: (from: number, to: number) => void;
}

function VersionsList({ versions, diff, onRestore, onDiff }: VersionsListProps) {
  return (
    <section className="sb-stack-tight" aria-label="Versions">
      <SectionHeader level={3} title={`Versions (${versions.length})`} />
      {versions.length === 0 ? (
        <p className="sb-hint">No snapshots yet. They appear when a document changes.</p>
      ) : (
        <ul className="sb-list">
          {versions.slice(0, VERSIONS_SHOWN).map((v) => (
            <li key={v.id} className="sb-edge">
              <Badge tone="neutral" icon={false}>v{v.version_seq}</Badge>
              <span className="sb-secondary sb-grow">{formatDateTime(v.created_at)}</span>
              <Button size="sm" variant="ghost" aria-label={`Restore version ${v.version_seq}`} onClick={() => onRestore(v.id)}>Restore</Button>
              <Button size="sm" variant="ghost" aria-label={`Diff version ${v.version_seq} against the latest`} onClick={() => onDiff(v.version_seq, versions[0].version_seq)}>Diff vs latest</Button>
            </li>
          ))}
        </ul>
      )}

      {diff && (
        <div className="sb-stack-tight" aria-live="polite">
          <SectionHeader level={4} title={`Diff v${diff.from_version} → v${diff.to_version}${diff.changed ? '' : ' (identical)'}`} />
          <pre tabIndex={0} className="sb-pre">{diff.diff || '(no differences)'}</pre>
        </div>
      )}
    </section>
  );
}

interface DocumentDrawerProps {
  doc: KbDocument;
  flash: Flash;
  onClose: () => void;
  onReindex: (id: number) => void;
  onRemove: (id: number) => void;
  onOpenById: (id: number) => void;
  /** A change in the drawer that the documents list should pick up. */
  onDocumentChanged: () => void;
}

/**
 * Detail view of one document, in four tabs. Each tab loads its own data only while open.
 * Mount it with `key={doc.id}` so each document starts from clean state.
 */
export function DocumentDrawer({ doc, flash, onClose, onReindex, onRemove, onOpenById, onDocumentChanged }: DocumentDrawerProps) {
  const [tab, setTab] = useState<DocumentTab>('overview');
  const detail = useKbDocumentDetail(doc, tab, onDocumentChanged);

  return (
    <Drawer
      open
      size="lg"
      title={doc.title ?? doc.path_rel ?? `Document #${doc.id}`}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={() => onReindex(doc.id)}>Reindex</Button>
          <Button variant="danger" onClick={() => onRemove(doc.id)}>Delete</Button>
          <Button variant="primary" onClick={onClose}>Close</Button>
        </>
      }
    >
      <Tabs label="Document sections" items={TABS} value={tab} onChange={(id) => setTab(id as DocumentTab)}>
        <TabPanel id="overview" className="sb-tabpanel">
          <DocumentHeader doc={doc} />
          <SummaryPanel documentId={doc.id} />
          <PageState request={detail.tags} isEmpty={() => false} what="tags">
            {(t) => (
              <DocumentTagsEditor
                applied={t.applied ?? []}
                suggestions={t.tags ?? []}
                proposing={detail.proposingTags}
                onCreate={detail.createTag}
                onApply={(id) => void detail.applyTag(id)}
                onReject={(id) => void detail.rejectTag(id)}
                onPropose={() => void detail.proposeTags()}
              />
            )}
          </PageState>
          <NoteActions documentId={doc.id} title={doc.title ?? undefined} onFlash={flash} />
        </TabPanel>

        <TabPanel id="content" className="sb-tabpanel">
          <PageState request={detail.chunks} isEmpty={() => false} what="chunks">
            {(rows) => <ChunksList chunks={rows} />}
          </PageState>
          <PageState request={detail.versions} isEmpty={() => false} what="versions">
            {(rows) => (
              <VersionsList
                versions={rows}
                diff={detail.diff}
                onRestore={(id) => void detail.restoreVersion(id)}
                onDiff={(from, to) => void detail.loadDiff(from, to)}
              />
            )}
          </PageState>
        </TabPanel>

        <TabPanel id="connections" className="sb-tabpanel">
          <PageState request={detail.connect} isEmpty={() => false} what="connect suggestions">
            {(c) => <ConnectSuggestions items={c.items ?? []} busy={detail.connectBusy} onConfirm={(id) => void detail.confirmConnect(id)} />}
          </PageState>
          <PageState request={detail.links} isEmpty={() => false} what="links">
            {(links) => (
              <LinksPanel
                links={links}
                busy={detail.linkBusy}
                onSearch={detail.searchLinkTargets}
                onCreate={detail.createLink}
                onDeleteEdge={(id) => void detail.deleteEdge(id)}
                onOpenDocument={onOpenById}
                linksStatus="ready"
                onRetryLinks={detail.links.reload}
                moreBacklinks={detail.moreBacklinks}
                moreBusy={detail.moreBusy}
                onLoadMoreBacklinks={() => void detail.loadMoreBacklinks()}
              />
            )}
          </PageState>
          <PageState request={detail.citations} isEmpty={() => false} what="citations">
            {(res) => <CitationsPanel citations={res.items} onExport={() => void detail.exportBibtex()} />}
          </PageState>
        </TabPanel>

        <TabPanel id="insights" className="sb-tabpanel">
          <ExplainPanel documentId={doc.id} />
          <MindMapView documentId={doc.id} />
          <QualityPanel documentId={doc.id} />
        </TabPanel>
      </Tabs>
    </Drawer>
  );
}
