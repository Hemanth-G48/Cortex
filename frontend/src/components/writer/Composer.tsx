import { useState } from 'react';
import { Link } from 'react-router-dom';
import { PageState } from '../../app/PageState';
import { Button, Checkbox, Field, Input, SearchInput, Select, Skeleton, Tag, Textarea } from '../../design/ui';
import type { UseRequestResult } from '../../data/useRequest';
import type { KbDocument } from '../../services/api';
import type { WriterLength, WriterLengthOption, WriterPurposeOption } from '../../services/api/types/writer';
import { noteTitle } from './writerShared';

interface ComposerProps {
  editing: boolean;
  title: string;
  onTitle: (v: string) => void;
  purpose: string;
  onPurpose: (v: string) => void;
  length: WriterLength;
  onLength: (v: WriterLength) => void;
  instructions: string;
  onInstructions: (v: string) => void;
  purposeOptions: WriterPurposeOption[];
  lengthOptions: WriterLengthOption[];
  maxSources: number;
  maxInstructions: number;
  notes: UseRequestResult<KbDocument[]>;
  noteSearch: string;
  onNoteSearch: (v: string) => void;
  onRunSearch: () => void;
  selectedIds: number[];
  selectedTitle: (id: number) => string;
  onToggleNote: (doc: KbDocument) => void;
  onRemoveNote: (id: number) => void;
  generating: boolean;
  onGenerate: () => void;
}

/** Draft settings and the source-note picker. Used for a new draft and for the settings of the open one. */
export const Composer = (p: ComposerProps) => {
  // With a draft open the editor is the point: only the title shows, the generation settings fold away.
  const [open, setOpen] = useState(false);
  const full = !p.editing || open;
  return (
    <section className="wr-card" aria-labelledby="wr-composer-h">
      <div className="wr-head">
        <h2 className="wr-h2" id="wr-composer-h">{p.editing ? 'Edit draft' : 'New draft'}</h2>
        {p.editing && (
          <Button size="sm" variant="ghost" aria-expanded={open} aria-controls="wr-settings" onClick={() => setOpen((o) => !o)}>
            {open ? 'Hide generation settings' : 'Generation settings'}
          </Button>
        )}
      </div>
      {!p.editing && <p className="wr-lead">Draft a longer document from your Second Brain notes, then edit and keep it. Your source notes are never changed.</p>}

      <div className="wr-row">
        <Field label="Title" className="wr-grow">
          <Input value={p.title} maxLength={300} placeholder="e.g. Cell Biology revision notes" onChange={(e) => p.onTitle(e.target.value)} />
        </Field>
        {full && (
        <Field label="Purpose" className="wr-purpose">
          <Select value={p.purpose} onChange={(e) => p.onPurpose(e.target.value)}>
            {p.purposeOptions.map((o) => (
              <option key={o.key} value={o.key}>{o.label}</option>
            ))}
          </Select>
        </Field>
        )}
      </div>

      {full && (
      <div className="wr-settings" id="wr-settings">

      <div className="wr-group">
        <span className="wr-label" id="wr-length-label">Length</span>
        <div role="group" aria-label="Length" className="wr-chips">
          {p.lengthOptions.map((o) => (
            <Button
              key={o.key}
              size="sm"
              variant={p.length === o.key ? 'primary' : 'secondary'}
              aria-pressed={p.length === o.key}
              title={o.description}
              onClick={() => p.onLength(o.key)}
            >
              {o.label}
              <span className="wr-words">{o.min_words}-{o.max_words}w</span>
            </Button>
          ))}
        </div>
      </div>

      <Field label="Instructions" help="Optional. For example: focus on definitions and worked examples; keep it exam-focused.">
        <Textarea value={p.instructions} maxLength={p.maxInstructions} rows={2} onChange={(e) => p.onInstructions(e.target.value)} />
      </Field>

      <div className="wr-group">
        <h3 className="wr-h3">
          Source notes <span className="wr-muted">({p.selectedIds.length}/{p.maxSources} selected)</span>
        </h3>
        <form
          className="wr-search"
          onSubmit={(e) => {
            e.preventDefault();
            p.onRunSearch();
          }}
        >
          <SearchInput aria-label="Search notes" value={p.noteSearch} onValueChange={p.onNoteSearch} placeholder="Search your Second Brain notes…" />
          <Button type="submit" variant="secondary">Search</Button>
        </form>

        {p.selectedIds.length > 0 && (
          <ul className="wr-chips wr-selected" aria-label="Selected notes">
            {p.selectedIds.map((id) => (
              <li key={id}>
                <Tag onRemove={() => p.onRemoveNote(id)}>{p.selectedTitle(id)}</Tag>
              </li>
            ))}
          </ul>
        )}

        <div className="wr-notes" aria-live="polite">
          <PageState
            request={p.notes}
            what="notes"
            empty={{
              title: 'No notes found',
              description: (
                <>
                  {p.noteSearch.trim() ? 'No note matches that search.' : 'Your Second Brain has no notes to draft from yet.'}{' '}
                  <Link to="/knowledge-base?tab=library">Open the Library</Link>
                </>
              ),
            }}
            skeleton={<div className="wr-skeleton"><Skeleton height="1.5rem" /><Skeleton height="1.5rem" /><Skeleton height="1.5rem" /></div>}
          >
            {(docs) => (
              <ul className="wr-note-list">
                {docs.map((doc) => (
                  <li key={doc.id}>
                    <Checkbox
                      label={noteTitle(doc)}
                      aria-label={`Select ${noteTitle(doc)}`}
                      checked={p.selectedIds.includes(doc.id)}
                      onChange={() => p.onToggleNote(doc)}
                    />
                  </li>
                ))}
              </ul>
            )}
          </PageState>
        </div>
      </div>

      <div className="wr-actions">
        <Button variant="primary" loading={p.generating} onClick={p.onGenerate}>
          {p.generating ? 'Generating…' : 'Generate draft'}
        </Button>
        {p.editing && <span className="wr-muted">Creates a new draft; the open one stays in your list.</span>}
        {p.generating && <span className="wr-muted" role="status">Writing your draft from {p.selectedIds.length} note{p.selectedIds.length === 1 ? '' : 's'}. This can take a minute.</span>}
      </div>
      </div>
      )}
    </section>
  );
};
