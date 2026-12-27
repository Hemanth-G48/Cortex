import { useState } from 'react';
import { Badge, Button, IconButton, SectionHeader } from '../../design/ui';
import { Minus, Plus } from '../../design/icons';
import { PageState } from '../../app/PageState';
import { errorText } from '../../data/errors';
import { useRequest } from '../../data/useRequest';
import { useToast } from '../../hooks/useToast';
import { downloadAsFile, endpoints, type KbMindMapNode } from '../../services/api';
import './secondBrain.css';

interface Props {
  documentId: number;
}

function TreeNode({ node, depth }: { node: KbMindMapNode; depth: number }) {
  const [open, setOpen] = useState(depth < 1);
  const hasChildren = node.children.length > 0;

  return (
    <li>
      <div className="sb-tree-row">
        {hasChildren ? (
          <IconButton size="sm" aria-label={`${open ? 'Collapse' : 'Expand'} ${node.label}`} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? <Minus size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
          </IconButton>
        ) : (
          <span className="sb-tree-spacer" aria-hidden="true" />
        )}
        <span className={depth === 0 ? 'sb-tree-root' : undefined}>{node.label}</span>
        {node.concepts.map((c) => <Badge key={c} tone="success" icon={false}>{c}</Badge>)}
      </div>
      {open && hasChildren && (
        <ul className="sb-tree">
          {node.children.map((child) => <TreeNode key={child.id} node={child} depth={depth + 1} />)}
        </ul>
      )}
    </li>
  );
}

export const MindMapView = ({ documentId }: Props) => {
  const { toast } = useToast();
  const tree = useRequest(['kb', 'doc', documentId, 'mindmap'], () => endpoints.kb.mindmap.get(documentId));
  const [exporting, setExporting] = useState<string | null>(null);

  const exportMap = async (format: 'markdown' | 'opml') => {
    setExporting(format);
    try {
      await downloadAsFile(endpoints.kb.mindmap.exportUrl(documentId, format), format === 'markdown' ? `mindmap-${documentId}.md` : `mindmap-${documentId}.opml`);
      toast(`Mind map exported as ${format === 'markdown' ? 'Markdown' : 'OPML'}`, 'success');
    } catch (e) {
      toast(`Export failed: ${errorText(e)}`, 'error');
    } finally {
      setExporting(null);
    }
  };

  return (
    <section className="sb-stack-tight" aria-label="Mind map">
      <SectionHeader
        level={3}
        title="Mind map"
        actions={
          tree.data ? (
            <>
              <Button size="sm" variant="secondary" loading={exporting === 'markdown'} disabled={exporting !== null} onClick={() => void exportMap('markdown')}>Export Markdown</Button>
              <Button size="sm" variant="secondary" loading={exporting === 'opml'} disabled={exporting !== null} onClick={() => void exportMap('opml')}>Export OPML</Button>
            </>
          ) : undefined
        }
      />
      <PageState request={tree} isEmpty={() => false} what="the mind map" skeleton={<p className="sb-hint" role="status">Building tree…</p>}>
        {(root) => (
          <div className="sb-scroll" tabIndex={0} role="group" aria-label="Mind map tree">
            <ul className="sb-tree sb-tree-top"><TreeNode node={root} depth={0} /></ul>
            {root.children.length === 0 && <p className="sb-hint">No headings detected. This document is flat.</p>}
          </div>
        )}
      </PageState>
    </section>
  );
};
