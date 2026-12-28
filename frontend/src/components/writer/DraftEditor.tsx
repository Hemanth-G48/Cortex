import type { KeyboardEvent, ReactNode } from 'react';
import { Badge, Button, Field, Textarea } from '../../design/ui';
import type { WriterDraft, WriterEditPreset } from '../../services/api/types/writer';

interface DraftEditorProps {
  active: WriterDraft;
  content: string;
  onContent: (v: string) => void;
  onSelect: (el: HTMLTextAreaElement) => void;
  dirty: boolean;
  canSave: boolean;
  saving: boolean;
  deleting: boolean;
  loading: boolean;
  onSave: () => void;
  onDownload: () => void;
  onDelete: () => void;
  purposeLabel: string;
  lengthLabel: string;
  // Edit with AI
  presets: WriterEditPreset[];
  preset: string | null;
  onPreset: (key: string | null) => void;
  instruction: string;
  onInstruction: (v: string) => void;
  maxInstructions: number;
  scope: 'document' | 'selection';
  onScope: (s: 'document' | 'selection') => void;
  selectedChars: number;
  hasSelection: boolean;
  hasEditInput: boolean;
  proposing: boolean;
  onPropose: () => void;
  proposal: ReactNode;
  history: ReactNode;
}

/** The open draft: editor, Edit with AI, sources. The proposal diff and the history are slotted in by the page. */
export const DraftEditor = (p: DraftEditorProps) => {
  const grounding = p.active.grounding ?? {};
  const warnings = grounding.warnings ?? [];
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (p.canSave) p.onSave();
    }
  };

  return (
    // data-shortcuts="off": app-level single-key shortcuts must not fire while typing a document.
    <section className="wr-card" data-shortcuts="off" aria-labelledby="wr-draft-h" aria-busy={p.loading}>
      <div className="wr-head">
        <h2 className="wr-h2" id="wr-draft-h">Draft</h2>
        <div className="wr-chips">
          <Badge tone={p.active.ai_generated ? 'success' : 'warning'}>
            {p.active.ai_generated ? 'AI-generated' : 'Plain draft — not AI-generated'}
          </Badge>
          <Badge tone="info" icon={false}>{p.purposeLabel}</Badge>
          <Badge tone="info" icon={false}>{p.lengthLabel}</Badge>
          {grounding.grounded === false && <Badge tone="danger">Not grounded in the selected notes</Badge>}
        </div>
      </div>

      <Field label="Draft content" help="Markdown. Select part of the text to edit just that part with AI. Ctrl+S saves.">
        <Textarea
          className="wr-editor"
          value={p.content}
          rows={22}
          onChange={(e) => p.onContent(e.target.value)}
          onSelect={(e) => p.onSelect(e.currentTarget)}
          onClick={(e) => p.onSelect(e.currentTarget)}
          onKeyUp={(e) => p.onSelect(e.currentTarget)}
          onKeyDown={onKeyDown}
        />
      </Field>

      <div className="wr-actions">
        <Button variant="primary" loading={p.saving} disabled={!p.canSave} onClick={p.onSave}>
          {p.saving ? 'Saving…' : 'Save'}
        </Button>
        <Button variant="secondary" onClick={p.onDownload}>Download .md</Button>
        <Button variant="danger" loading={p.deleting} onClick={p.onDelete}>
          {p.deleting ? 'Deleting…' : 'Delete'}
        </Button>
        {p.dirty && <Badge tone="warning">Unsaved changes</Badge>}
      </div>

      <section className="wr-section" data-testid="writer-edit-panel" aria-label="Edit with AI panel">
        <h3 className="wr-h3">Edit with AI</h3>
        <p className="wr-muted">Choose a preset or describe the edit. The AI returns replacement text; Cortex computes the diff from your saved draft.</p>
        <div role="group" aria-label="Edit presets" className="wr-chips">
          {p.presets.map((preset) => (
            <Button
              key={preset.key}
              size="sm"
              variant={p.preset === preset.key ? 'primary' : 'secondary'}
              aria-pressed={p.preset === preset.key}
              title={preset.description}
              onClick={() => p.onPreset(p.preset === preset.key ? null : preset.key)}
            >
              {preset.label}
            </Button>
          ))}
        </div>
        <Field label="Edit instruction" help="Optional. For example: make the second paragraph more concise.">
          <Textarea value={p.instruction} maxLength={p.maxInstructions} rows={2} onChange={(e) => p.onInstruction(e.target.value)} />
        </Field>
        <div className="wr-group">
          <span className="wr-label">Applying to</span>
          <div role="group" aria-label="Edit scope" className="wr-chips">
            <Button size="sm" variant={p.scope === 'document' ? 'primary' : 'secondary'} aria-pressed={p.scope === 'document'} onClick={() => p.onScope('document')}>
              Whole document
            </Button>
            {p.hasSelection && (
              <Button size="sm" variant={p.scope === 'selection' ? 'primary' : 'secondary'} aria-pressed={p.scope === 'selection'} onClick={() => p.onScope('selection')}>
                Selected text ({p.selectedChars} chars)
              </Button>
            )}
          </div>
        </div>
        {p.dirty && <p className="wr-warn" data-testid="edit-dirty-warning">Save your changes before proposing an AI edit.</p>}
        <div className="wr-actions">
          <Button variant="primary" loading={p.proposing} disabled={!p.hasEditInput || p.dirty} onClick={p.onPropose}>
            {p.proposing ? 'Proposing edit…' : 'Propose edit'}
          </Button>
          {!p.hasEditInput && !p.dirty && <span className="wr-muted">Choose a preset or enter an instruction.</span>}
          {p.proposing && <span className="wr-muted" role="status">Asking the AI. This can take a minute.</span>}
        </div>
      </section>

      {p.proposal}

      <section className="wr-section" aria-labelledby="wr-sources-h">
        <h3 className="wr-h3" id="wr-sources-h">Sources used</h3>
        {p.active.sources.length === 0 ? (
          <p className="wr-muted">No source notes recorded.</p>
        ) : (
          <ul className="wr-sources" aria-label="Source notes">
            {p.active.sources.map((source) => (
              <li key={source.id}>
                {source.title}{' '}
                <span className="wr-muted">(note {source.id}{source.char_count ? `, ${source.char_count.toLocaleString()} chars` : ''})</span>
              </li>
            ))}
          </ul>
        )}
        {(grounding.cited_source_ids?.length || grounding.uncited_source_ids?.length) ? (
          <p className="wr-muted">
            Cited by the draft: {grounding.cited_source_ids?.length ? grounding.cited_source_ids.join(', ') : 'none'}
            {grounding.uncited_source_ids?.length ? ` · Not cited: ${grounding.uncited_source_ids.join(', ')}` : ''}
            {grounding.elaboration_markers ? ` · ${grounding.elaboration_markers} elaboration marker(s) [elaboration]` : ''}
          </p>
        ) : null}
        {warnings.length > 0 && (
          <ul className="wr-warnings" aria-label="Grounding warnings" data-testid="writer-warnings">
            {warnings.map((w, i) => <li key={i}>{w}</li>)}
          </ul>
        )}
      </section>

      {p.history}
    </section>
  );
};
