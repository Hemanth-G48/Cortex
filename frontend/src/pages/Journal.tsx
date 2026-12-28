import { useMemo, useState } from 'react';
import { Button, EmptyState, FilterBar, SearchInput, Select, Skeleton, Tag, useConfirm } from '../design/ui';
import { Plus } from '../design/icons';
import { PageState } from '../app/PageState';
import { usePageActions } from '../app/pageContext';
import { useMutation } from '../data/useMutation';
import { endpoints } from '../services/api';
import type { JournalEntry } from '../services/api';
import { JournalEntryDialog } from '../components/lifeplanner/JournalEntryDialog';
import { DEFAULT_MOODS, MOOD_EMOJI, useJournal, useMoodAnalytics } from '../components/lifeplanner/lifeData';
import '../components/lifeplanner/life.css';

/** Entries shown at a time: a long journal renders in windows instead of all at once. */
const WINDOW = 60;

const formatDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });

const JournalSkeleton = () => (
  <div className="lf-entry-grid" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} height="9rem" />)}</div>
);

/** Journal tab of the Life hub: reflections with a mood and tags; write, edit, delete (with Undo). */
export const Journal = () => {
  const entries = useJournal();
  const mood = useMoodAnalytics();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<JournalEntry | 'new' | null>(null);
  const [query, setQuery] = useState('');
  const [moodFilter, setMoodFilter] = useState('');
  const [shown, setShown] = useState(WINDOW);

  usePageActions(<Button variant="primary" leadingIcon={<Plus size={16} />} onClick={() => setEditing('new')}>New entry</Button>);

  // Mood chips are ordered by the user's real mood distribution (defect #41); the defaults cover an empty or offline mood service.
  const moods = useMemo<readonly string[]>(() => {
    const ranked = (mood.data?.distribution ?? []).filter((d) => d.count > 0).sort((a, b) => b.count - a.count).map((d) => d.mood);
    return ranked.length ? ranked : DEFAULT_MOODS;
  }, [mood.data]);

  const remove = useMutation((e: JournalEntry) => endpoints.journal.delete(e.id), {
    invalidate: [['journal']],
    success: (_r, e) => `Deleted the entry from ${formatDate(e.date)}`,
    error: "Couldn't delete the entry",
    undo: (_r, e) => endpoints.journal.create({ date: e.date, content: e.content, mood: e.mood, tags: e.tags }),
  });

  const askDelete = async (e: JournalEntry) => {
    const ok = await confirm({
      title: 'Delete this journal entry?',
      message: `The entry from ${formatDate(e.date)} is removed. You can undo right after.`,
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (ok) void remove.mutate(e);
  };

  const newButton = <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={() => setEditing('new')}>New entry</Button>;

  return (
    <div className="lf-page">
      <PageState
        request={entries}
        what="journal entries"
        skeleton={<JournalSkeleton />}
        empty={{ title: 'No journal entries yet', description: 'Write your first reflection to start tracking your moods and thoughts.', action: newButton }}
      >
        {(list) => {
          const q = query.trim().toLowerCase();
          const filtered = list.filter((e) => (!moodFilter || e.mood === moodFilter) && (!q || `${e.content} ${e.tags ?? ''}`.toLowerCase().includes(q)));
          const visible = filtered.slice(0, shown);
          const active = (q ? 1 : 0) + (moodFilter ? 1 : 0);
          return (
            <>
              <FilterBar
                label="Filter journal entries"
                search={<SearchInput aria-label="Search entries" placeholder="Search entries" value={query} onValueChange={(v) => { setQuery(v); setShown(WINDOW); }} />}
                activeCount={active}
                onClear={() => { setQuery(''); setMoodFilter(''); setShown(WINDOW); }}
              >
                <Select aria-label="Filter by mood" value={moodFilter} onChange={(e) => { setMoodFilter(e.target.value); setShown(WINDOW); }}>
                  <option value="">All moods</option>
                  {[...new Set(list.map((e) => e.mood).filter((m): m is string => !!m))].map((m) => <option key={m} value={m}>{m}</option>)}
                </Select>
              </FilterBar>
              <p className="lf-muted" role="status" aria-live="polite">
                {filtered.length === list.length ? `${list.length} ${list.length === 1 ? 'entry' : 'entries'}` : `${filtered.length} of ${list.length} entries`}
              </p>
              {filtered.length === 0 ? (
                <EmptyState title="No entries match" description="Try a different search or mood." />
              ) : (
                <ul className="lf-entry-grid">
                  {visible.map((e) => (
                    <li key={e.id} className="lf-panel lf-entry">
                      <div className="lf-entry-head">
                        <span className="lf-muted">{formatDate(e.date)}</span>
                        <span className="lf-entry-mood"><span aria-hidden="true">{MOOD_EMOJI[e.mood ?? ''] ?? '😐'}</span> {e.mood ?? 'No mood'}</span>
                      </div>
                      <p className="lf-entry-text">{e.content}</p>
                      {e.tags && (
                        <div className="lf-tags">{e.tags.split(',').map((t) => t.trim()).filter(Boolean).map((t, i) => <Tag key={`${t}-${i}`}>{t}</Tag>)}</div>
                      )}
                      <div className="lf-entry-actions">
                        <Button size="sm" variant="ghost" aria-label={`Edit entry from ${formatDate(e.date)}`} onClick={() => setEditing(e)}>Edit</Button>
                        <Button size="sm" variant="ghost" aria-label={`Delete entry from ${formatDate(e.date)}`} onClick={() => void askDelete(e)}>Delete</Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {filtered.length > shown && (
                <div className="lf-more-row">
                  <Button variant="secondary" onClick={() => setShown((n) => n + WINDOW)}>Show {Math.min(WINDOW, filtered.length - shown)} more ({filtered.length - shown} left)</Button>
                </div>
              )}
            </>
          );
        }}
      </PageState>
      {editing && <JournalEntryDialog entry={editing === 'new' ? null : editing} moods={moods} onClose={() => setEditing(null)} />}
    </div>
  );
};
