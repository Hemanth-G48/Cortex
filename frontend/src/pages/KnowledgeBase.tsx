import { useCallback, useState } from 'react';
import { confirmDelete } from '../utils/confirm';
import { Header } from '../components/layout/Header';
import { Phase10Panel } from '../components/kb/Phase10Panel';
import { DocumentDrawer } from '../components/kb/library/DocumentDrawer';
import { DocumentsSection } from '../components/kb/library/DocumentsSection';
import { AddSourceModal, ClipWebPageModal, ImportPaperModal, UploadModal } from '../components/kb/library/LibraryModals';
import { AutomationSection, DuplicatesSection, JobsSection } from '../components/kb/library/MaintenanceSections';
import { SourcesSection } from '../components/kb/library/SourcesSection';
import { StatsStrip } from '../components/kb/library/StatsStrip';
import { useActiveDocument } from '../hooks/kb/useKbDocumentDetail';
import { useKbFilters } from '../hooks/kb/useKbFilters';
import { useKbLibrary } from '../hooks/kb/useKbLibrary';
import { useKbMaintenance } from '../hooks/kb/useKbMaintenance';
import { useKbSources } from '../hooks/kb/useKbSources';
import { useNotice } from '../hooks/kb/useNotice';

type OpenModal = 'source' | 'upload' | 'paper' | 'clip' | null;

/**
 * Second Brain library: sources, documents, maintenance queues and jobs.
 *
 * This component only composes. Data and API calls live in `hooks/kb/*`,
 * markup in `components/kb/library/*`. Filters and the open document are kept
 * in the URL (`source`, `status`, `q`, `doc`).
 */
export const KnowledgeBase = () => {
  const { notice, flash } = useNotice();
  const filters = useKbFilters();
  const library = useKbLibrary(filters, flash);
  const sourceActions = useKbSources(library.sources, flash, library.refresh);
  const maintenance = useKbMaintenance(flash, library.refresh);
  const { activeDoc, open, openById, close } = useActiveDocument(filters.docId, filters.setDocId, flash);
  const [modal, setModal] = useState<OpenModal>(null);
  const closeModal = useCallback(() => setModal(null), []);

  const { refreshDocs, removeDocument } = library;
  const { remove: removeSourceById } = sourceActions;

  const removeDoc = async (id: number) => {
    if (!confirmDelete('this document')) return;
    if ((await removeDocument(id)) && activeDoc?.id === id) close();
  };

  const removeSource = async (id: number) => {
    if ((await removeSourceById(id)) && activeDoc?.source_id === id) close();
  };

  const onDocumentChanged = useCallback(() => void refreshDocs(true), [refreshDocs]);

  return (
    <div className="page-section">
      <Header title="Second Brain" />

      {/* Always mounted so screen readers announce messages as they appear. */}
      <div role="status" aria-live="polite">
        {notice && (
          <div
            style={{
              padding: '0.6rem 1rem',
              borderRadius: '8px',
              marginBottom: '1rem',
              background: 'var(--accent, #2563eb)22',
              color: 'var(--text-primary)',
              fontSize: '0.85rem',
            }}
          >
            {notice}
          </div>
        )}
      </div>

      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
        <button type="button" className="btn btn-primary" onClick={() => setModal('source')}>
          ＋ Add Source
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => setModal('upload')}>
          📤 Upload Document
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => setModal('paper')}>
          📄 Import arXiv Paper
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => setModal('clip')}>
          ✂️ Clip Web Page
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={library.busy === 'backfill'}
          onClick={() => void library.backfillAll()}
        >
          {library.busy === 'backfill' ? 'Queuing…' : '⟳ Reindex All'}
        </button>
      </div>

      {library.stats && <StatsStrip stats={library.stats} />}

      <SourcesSection
        sources={library.sources}
        loading={library.loading}
        error={library.error}
        onRetry={() => void library.refreshOverview()}
        busy={sourceActions.busy}
        syncStatuses={sourceActions.syncStatuses}
        onAddSource={() => setModal('source')}
        actions={{
          scan: (id, folder) => void sourceActions.scan(id, folder),
          sync: (id) => void sourceActions.sync(id),
          saveSyncPath: (id, path) => void sourceActions.saveSyncPath(id, path),
          reindex: (id) => void sourceActions.reindex(id),
          toggle: (source) => void sourceActions.toggle(source),
          remove: (id) => void removeSource(id),
        }}
      />

      <DocumentsSection
        rows={library.rows}
        total={library.total}
        loading={library.docsLoading}
        error={library.docsError}
        onRetry={() => void refreshDocs()}
        sources={library.sources}
        source={filters.source}
        status={filters.status}
        query={filters.query}
        onSourceChange={filters.setSource}
        onStatusChange={filters.setStatus}
        onQueryChange={filters.setQuery}
        onClearFilters={filters.clear}
        onOpen={open}
        onOpenById={openById}
        onReindex={(id) => void library.reindexDocument(id)}
        onRemove={(id) => void removeDoc(id)}
      />

      <DuplicatesSection
        duplicates={maintenance.duplicates}
        total={maintenance.duplicatesTotal}
        scanning={maintenance.scanning}
        onScan={() => void maintenance.scanDuplicates()}
        onMerge={(keepId, mergeId) => void maintenance.mergeDuplicate(keepId, mergeId)}
        onArchive={(id) => void maintenance.archiveDuplicate(id)}
      />

      <AutomationSection
        jobs={maintenance.autoJobs}
        running={maintenance.autoRunning}
        onRun={(name) => void maintenance.runAutoJob(name)}
      />

      <Phase10Panel onFlash={flash} />

      <JobsSection jobs={library.jobs} />

      {activeDoc && (
        <DocumentDrawer
          key={activeDoc.id}
          doc={activeDoc}
          flash={flash}
          onClose={close}
          onReindex={(id) => void library.reindexDocument(id)}
          onRemove={(id) => void removeDoc(id)}
          onOpenById={openById}
          onDocumentChanged={onDocumentChanged}
        />
      )}

      {modal === 'source' && (
        <AddSourceModal busy={sourceActions.busy === 'source'} onClose={closeModal} onAdd={sourceActions.add} />
      )}
      {modal === 'upload' && (
        <UploadModal busy={library.busy === 'upload'} onClose={closeModal} onUpload={library.uploadFile} />
      )}
      {modal === 'paper' && (
        <ImportPaperModal busy={library.busy === 'paper'} onClose={closeModal} onImport={library.importPaper} />
      )}
      {modal === 'clip' && (
        <ClipWebPageModal onClose={closeModal} onSaved={() => void library.refresh()} flash={flash} />
      )}
    </div>
  );
};
