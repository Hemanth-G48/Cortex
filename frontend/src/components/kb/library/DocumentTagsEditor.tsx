import { useState } from 'react';
import type { KbTagSuggestion } from '../../../services/api';
import { smallInput } from './format';

const tinyButton = { padding: 0, minWidth: 0, fontSize: '0.68rem' } as const;
const empty = { fontSize: '0.72rem', color: 'var(--text-secondary)' } as const;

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
export function DocumentTagsEditor({
  applied,
  suggestions,
  proposing,
  onCreate,
  onApply,
  onReject,
  onPropose,
}: DocumentTagsEditorProps) {
  const [name, setName] = useState('');
  const pending = suggestions.filter((t) => t.provenance !== 'rule');

  const submit = async () => {
    if (await onCreate(name)) setName('');
  };

  return (
    <>
      <h4 style={{ fontSize: '0.85rem', margin: '0.75rem 0 0.35rem' }}>
        🏷️ Tags <span style={{ fontWeight: 400, color: 'var(--text-secondary)' }}>({applied.length} on note)</span>
      </h4>
      {applied.length === 0 ? (
        <p style={empty}>No tags on this note yet.</p>
      ) : (
        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
          {applied.map((t) => (
            <span
              key={`applied-${t.tag_id}`}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.3rem',
                fontSize: '0.72rem',
                background: 'var(--accent, #2563eb)18',
                color: 'var(--accent, #2563eb)',
                padding: '0.15rem 0.55rem',
                borderRadius: 999,
              }}
            >
              #{t.name}
              {t.provenance === 'manual' && (
                <button
                  type="button"
                  className="btn btn-sm"
                  style={tinyButton}
                  title="Remove tag"
                  aria-label={`Remove tag ${t.name}`}
                  onClick={() => onReject(t.tag_id)}
                >
                  ✕
                </button>
              )}
            </span>
          ))}
        </div>
      )}

      <form
        style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.5rem' }}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Add a tag…"
          aria-label="New tag name"
          style={{ ...smallInput, flex: 1, minWidth: 140, fontSize: '0.75rem', padding: '0.3rem 0.55rem' }}
        />
        <button type="submit" className="btn btn-sm" disabled={!name.trim()}>
          Add
        </button>
        <button
          type="button"
          className="btn btn-sm"
          title="Quick-tag this note as a course — it will appear on the Courses page after sync"
          aria-label="Prefix the tag with course:"
          onClick={() => setName((prev) => (prev.startsWith('course:') ? prev : `course:${prev}`))}
        >
          course: 💡
        </button>
      </form>

      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', margin: '0.5rem 0 0.35rem' }}>
        <h4 style={{ fontSize: '0.85rem', margin: 0 }}>✨ Suggested tags</h4>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          disabled={proposing}
          title="Re-run the AI tag proposal for this note and save the suggestions (browsing never triggers AI)"
          onClick={onPropose}
        >
          {proposing ? 'Suggesting…' : '✨ Suggest with AI'}
        </button>
      </div>
      {pending.length === 0 ? (
        <p style={empty}>No suggestions yet — click “Suggest with AI” to analyze this note.</p>
      ) : (
        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
          {pending.map((t) => (
            <span
              key={t.tag_id}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.3rem',
                fontSize: '0.72rem',
                background: '#f59e0b22',
                color: 'var(--warning)',
                padding: '0.15rem 0.55rem',
                borderRadius: 999,
              }}
            >
              #{t.name}
              <button
                type="button"
                className="btn btn-sm"
                style={tinyButton}
                title="Apply"
                aria-label={`Apply tag ${t.name}`}
                onClick={() => onApply(t.tag_id)}
              >
                ✓
              </button>
              <button
                type="button"
                className="btn btn-sm"
                style={tinyButton}
                title="Dismiss"
                aria-label={`Dismiss tag ${t.name}`}
                onClick={() => onReject(t.tag_id)}
              >
                ✕
              </button>
            </span>
          ))}
        </div>
      )}
    </>
  );
}
