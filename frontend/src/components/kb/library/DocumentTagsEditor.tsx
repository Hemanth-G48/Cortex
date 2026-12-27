import { useState } from 'react';
import { Badge, Button, Field, IconButton, Input, SectionHeader, Tag } from '../../../design/ui';
import { Check, X } from '../../../design/icons';
import type { KbTagSuggestion } from '../../../services/api';
import '../secondBrain.css';

interface DocumentTagsEditorProps {
  applied: KbTagSuggestion[];
  suggestions: KbTagSuggestion[];
  proposing: boolean;
  onCreate: (name: string) => Promise<boolean>;
  onApply: (tagId: number) => void;
  onReject: (tagId: number) => void;
  onPropose: () => void;
}

/** Tags on a note, the add-tag form, and AI suggestions awaiting a decision. */
export function DocumentTagsEditor({ applied, suggestions, proposing, onCreate, onApply, onReject, onPropose }: DocumentTagsEditorProps) {
  const [name, setName] = useState('');
  const pending = suggestions.filter((t) => t.provenance !== 'rule');

  const submit = async () => {
    if (await onCreate(name)) setName('');
  };

  return (
    <section className="sb-stack-tight" aria-label="Tags">
      <SectionHeader level={3} title={`Tags (${applied.length} on this note)`} />
      {applied.length === 0 ? (
        <p className="sb-hint">No tags on this note yet.</p>
      ) : (
        <div className="sb-chip-row">
          {applied.map((t) =>
            t.provenance === 'manual' ? (
              <Tag key={`applied-${t.tag_id}`} onRemove={() => onReject(t.tag_id)}>{`#${t.name}`}</Tag>
            ) : (
              <Tag key={`applied-${t.tag_id}`}>{`#${t.name}`}</Tag>
            ),
          )}
        </div>
      )}

      <form className="sb-form-inline" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="New tag name" hideLabel>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Add a tag…" />
        </Field>
        <Button type="submit" disabled={!name.trim()}>Add</Button>
        <Button
          title="Quick-tag this note as a course. It will appear on the Courses page after sync."
          aria-label="Prefix the tag with course:"
          onClick={() => setName((prev) => (prev.startsWith('course:') ? prev : `course:${prev}`))}
        >
          course:
        </Button>
      </form>

      <SectionHeader
        level={3}
        title="Suggested tags"
        actions={
          <Button
            size="sm"
            loading={proposing}
            title="Re-run the AI tag proposal for this note and save the suggestions (browsing never triggers AI)"
            onClick={onPropose}
          >
            {proposing ? 'Suggesting…' : 'Suggest with AI'}
          </Button>
        }
      />
      {pending.length === 0 ? (
        <p className="sb-hint">No suggestions yet. Choose “Suggest with AI” to analyze this note.</p>
      ) : (
        <ul className="sb-chip-row">
          {pending.map((t) => (
            <li key={t.tag_id} className="sb-row">
              <Badge tone="warning" icon={false}>#{t.name} · suggested</Badge>
              <IconButton size="sm" aria-label={`Apply tag ${t.name}`} onClick={() => onApply(t.tag_id)}><Check size={14} aria-hidden="true" /></IconButton>
              <IconButton size="sm" aria-label={`Dismiss tag ${t.name}`} onClick={() => onReject(t.tag_id)}><X size={14} aria-hidden="true" /></IconButton>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
