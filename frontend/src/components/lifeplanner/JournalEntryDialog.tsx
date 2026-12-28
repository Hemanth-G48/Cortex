import { useState } from 'react';
import { Button, Dialog, Field, Input, DateInput, Textarea } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { JournalEntry } from '../../services/api';
import { localIso } from '../../utils/localDate';
import { MOOD_EMOJI } from './lifeData';
import './life.css';

interface Props {
  /** null = a new entry. */
  entry: JournalEntry | null;
  moods: readonly string[];
  onClose: () => void;
}

/** Write or edit a journal entry: when, what, how it felt and optional tags. */
export const JournalEntryDialog = ({ entry, moods, onClose }: Props) => {
  const [date, setDate] = useState(entry?.date ?? localIso());
  const [content, setContent] = useState(entry?.content ?? '');
  const [mood, setMood] = useState(entry?.mood ?? 'happy');
  const [tags, setTags] = useState(entry?.tags ?? '');
  const [submitted, setSubmitted] = useState(false);

  const save = useMutation(
    async (d: { date: string; content: string; mood: string; tags: string }) => {
      if (!entry) return endpoints.journal.create({ date: d.date, content: d.content, mood: d.mood, tags: d.tags });
      // The API replaces the whole entry: refetch so the PUT carries the stored copy, not this page's snapshot.
      const fresh = (await endpoints.journal.list()).find((x) => x.id === entry.id);
      if (!fresh) throw new Error('This entry no longer exists.');
      // Only fields this form changed override the stored copy, so an edit elsewhere to the others survives.
      const changed = Object.fromEntries(Object.entries(d).filter(([k, v]) => v !== (entry[k as keyof typeof d] ?? ''))) as Partial<typeof d>;
      const next = { ...fresh, ...changed };
      return endpoints.journal.update(entry.id, { date: next.date, content: next.content, mood: next.mood, tags: next.tags });
    },
    { invalidate: [['journal']], success: entry ? 'Entry updated' : 'Entry saved', error: "Couldn't save the entry" },
  );

  const contentError = content.trim() ? undefined : 'Write something first.';
  const submit = async () => {
    if (save.isPending) return;
    setSubmitted(true);
    if (contentError) return;
    const res = await save.mutate({ date, content, mood, tags: tags.trim() });
    if (res.ok) onClose();
  };

  // A mood the entry already has stays selectable even when it is not in the ranked list.
  const options = entry?.mood && !moods.includes(entry.mood) ? [entry.mood, ...moods] : moods;

  return (
    <Dialog
      open
      title={entry ? 'Edit journal entry' : 'New journal entry'}
      onClose={onClose}
      busy={save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} loading={save.isPending}>{entry ? 'Save changes' : 'Save entry'}</Button>
        </>
      }
    >
      <form className="lf-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
        <Field label="Entry" error={submitted ? contentError : undefined} required>
          <Textarea rows={6} placeholder="What's on your mind?" value={content} onChange={(e) => setContent(e.target.value)} autoFocus />
        </Field>
        <div className="lf-form-row">
          <Field label="Date">
            <DateInput value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Tags" help="Comma-separated.">
            <Input placeholder="e.g. study, gratitude" value={tags} onChange={(e) => setTags(e.target.value)} />
          </Field>
        </div>
        <div role="group" aria-labelledby="lf-mood-label" className="lf-mood-group">
          <span id="lf-mood-label" className="ds-field-label">Mood</span>
          <div className="lf-mood-chips">
            {options.map((m) => (
              <Button
                key={m}
                size="sm"
                variant={mood === m ? 'primary' : 'secondary'}
                aria-label={m}
                aria-pressed={mood === m}
                onClick={() => setMood(m)}
              >
                <span aria-hidden="true">{MOOD_EMOJI[m] ?? '🙂'}</span> {m}
              </Button>
            ))}
          </div>
        </div>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};
