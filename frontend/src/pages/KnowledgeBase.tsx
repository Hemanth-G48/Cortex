import { lazy, Suspense, useCallback, useState } from 'react';
import { usePageActions } from '../app/pageContext';
import { Button, IconButton, Menu, SectionHeader, Skeleton } from '../design/ui';
import { Ellipsis, Plus } from '../design/icons';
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
import { useFlash } from '../hooks/kb/useNotice';
import '../components/kb/secondBrain.css';

// The intelligence panel is large and only reached by scrolling to it, so it loads on demand.
const Phase10Panel = lazy(() => import('../components/kb/Phase10Panel').then((m) => ({ default: m.Phase10Panel })));

type OpenModal = 'source' | 'upload' | 'paper' | 'clip' | null;

/**
 * Second Brain library: sources, documents, maintenance queues and jobs.
 *
 * This component only composes. Data and API calls live in `hooks/kb/*`, markup in `components/kb/library/*`.
 * Filters, the page and the open document are kept in the URL (`source`, `status`, `q`, `page`, `doc`).
 */
export const KnowledgeBase = () => {
  const flash = useFlash();
  const filters = useKbFilters();
  const library = useKbLibrary(filters);
  const sourceActions = useKbSources(library.sources.data ?? []);
  const maintenance = useKbMaintenance();
  const { activeDoc, open, openById, close } = useActiveDocument(filters.docId, filters.setDocId, flash);
  const [modal, setModal] = useState<OpenModal>(null);
  const closeModal = useCallback(() => setModal(null), []);

  const { removeDocument, reindexDocument } = library;
  const { remove: removeSourceById } = sourceActions;
  const { reload: reloadDocs } = library.docs;

  const removeDoc = async (id: number, name: string) => {
    if ((await removeDocument(id, name)) && activeDoc?.id === id) close();
  };

  usePageActions(
    <>
      <Menu
        label="Import"
        placement="bottom-end"
        items={[
          { id: 'upload', label: 'Upload a document…', onSelect: () => setModal('upload') },
          { id: 'paper', label: 'Import an arXiv paper…', onSelect: () => setModal('paper') },
          { id: 'clip', label: 'Clip a web page…', onSelect: () => setModal('clip') },
        ]}
        trigger={(p) => <Button variant="secondary" {...p}>Import</Button>}
      />
      <Menu
        label="More library actions"
        placement="bottom-end"
        items={[{ id: 'reindex', label: 'Reindex all documents…', onSelect: () => void library.backfillAll(), disabled: library.reindexing }]}
        trigger={(p) => (
          <IconButton aria-label="More library actions" {...p}>
            <Ellipsis size={16} aria-hidden="true" />
          </IconButton>
        )}
      />
      <Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={() => setModal('source')}>Add source</Button>
    </>,
  );

  return (
    <div className="sb-stack">
      <p className="sb-hint">Everything indexed from your connected sources. Quick notes written in the Notes tab are a separate store.</p>

      {library.stats.data && <StatsStrip stats={library.stats.data} />}

      <SourcesSection
        sources={library.sources.data}
        loading={library.sources.status === 'loading'}
        error={library.sources.status === 'error' ? (library.sources.error?.userMessage ?? 'Could not load sources') : null}
        onRetry={library.sources.reload}
        busy={sourceActions.busy}
        syncStatuses={sourceActions.syncStatuses}
        onAddSource={() => setModal('source')}
        actions={{
          scan: (id, folder) => void sourceActions.scan(id, folder),
          sync: (id) => void sourceActions.sync(id),
          saveSyncPath: (id, path) => void sourceActions.saveSyncPath(id, path),
          reindex: (id) => void sourceActions.reindex(id),
          toggle: (source) => void sourceActions.toggle(source),
          remove: async (source) => {
            if ((await removeSourceById(source.id, source.name)) && activeDoc?.source_id === source.id) close();
          },
        }}
      />

      <DocumentsSection
        docs={library.docs}
        page={filters.page}
        onPageChange={filters.setPage}
        sources={library.sources.data ?? []}
        source={filters.source}
        status={filters.status}
        query={filters.query}
        onSourceChange={filters.setSource}
        onStatusChange={filters.setStatus}
        onQueryChange={filters.setQuery}
        onClearFilters={filters.clear}
        onOpen={open}
        onOpenById={openById}
        onReindex={reindexDocument}
        onRemove={(id, name) => void removeDoc(id, name)}
      />

      <DuplicatesSection
        request={maintenance.duplicates}
        scanning={maintenance.scanning}
        onScan={maintenance.scanDuplicates}
        onMerge={(keepId, mergeId) => void maintenance.mergeDuplicate(keepId, mergeId)}
        onArchive={maintenance.archiveDuplicate}
      />

      <AutomationSection request={maintenance.automation} running={maintenance.autoRunning} onRun={(name) => void maintenance.runAutoJob(name)} />

      <section className="sb-section" aria-label="Intelligence">
        <SectionHeader level={2} title="Intelligence" description="Agents, recommendations, memory and reflection over your notes." />
        <Suspense fallback={<Skeleton height="8rem" />}>
          <Phase10Panel onFlash={flash} />
        </Suspense>
      </section>

      <JobsSection request={library.jobs} />

      {activeDoc && (
        <DocumentDrawer
          key={activeDoc.id}
          doc={activeDoc}
          flash={flash}
          onClose={close}
          onReindex={reindexDocument}
          onRemove={(id) => void removeDoc(id, activeDoc.title ?? activeDoc.path_rel ?? `document #${id}`)}
          onOpenById={openById}
          onDocumentChanged={reloadDocs}
        />
      )}

      {modal === 'source' && <AddSourceModal busy={sourceActions.busy === 'source'} onClose={closeModal} onAdd={sourceActions.add} />}
      {modal === 'upload' && <UploadModal busy={library.uploading} onClose={closeModal} onUpload={library.uploadFile} />}
      {modal === 'paper' && <ImportPaperModal busy={library.importing} onClose={closeModal} onImport={library.importPaper} />}
      {modal === 'clip' && <ClipWebPageModal onClose={closeModal} onSaved={reloadDocs} flash={flash} />}
    </div>
  );
};
