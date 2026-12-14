import { useEffect, useState } from 'react';
import { dayApi, type DayReview } from '../../services/api';

const styles = {
  card: { padding: '1rem 1.15rem' },
  title: { fontSize: '0.85rem', fontWeight: 700, margin: 0, display: 'flex', alignItems: 'center', gap: '0.45rem' },
  sub: { fontSize: '0.7rem', color: 'var(--text-muted)', textTransform: 'uppercase' as const, letterSpacing: '0.05em' },
  subBlock: { fontSize: '0.7rem', color: 'var(--text-muted)', textTransform: 'uppercase' as const, letterSpacing: '0.05em', marginTop: '0.8rem' },
  row: {
    display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.45rem 0.15rem',
    borderBottom: '1px solid var(--border)', fontSize: '0.8rem',
  },
  empty: { fontSize: '0.75rem', color: 'var(--text-muted)', padding: '0.4rem 0' },
  chip: {
    fontSize: '0.6rem', fontWeight: 700, textTransform: 'uppercase' as const, letterSpacing: '0.04em',
    padding: '0.1rem 0.45rem', borderRadius: 999, flexShrink: 0,
  },
  input: {
    width: '100%', padding: '0.45rem 0.6rem', borderRadius: 8, fontSize: '0.8rem',
    border: '1px solid var(--border)', background: 'transparent', color: 'inherit',
    boxSizing: 'border-box' as const,
  },
};

/**
 * Learning journal: the last 7 daily reviews (read-only) plus today's
 * editable next focus and "What I learned". Saving an edited next focus
 * marks today's row as owner-edited, so a later automatic review never
 * overwrites it and tomorrow's plan carries the edited focus.
 *
 * `today` is `/api/kb/today`'s date for the page being rendered; the
 * editable fields seed from today's review (or blank when none exists yet)
 * and re-seed when the server row changes (e.g. after "Review my day").
 */
export const LearningJournalCard = ({ today }: { today: string }) => {
  const [history, setHistory] = useState<DayReview[]>([]);
  const [nextFocus, setNextFocus] = useState('');
  const [learned, setLearned] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadedToday, setLoadedToday] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const rows = await dayApi.reviews(7);
        if (cancelled) return;
        setHistory(rows);
        setError(null);
        const todays = rows.find((r) => r.date === today);
        setNextFocus(todays?.next_focus ?? '');
        setLearned(todays?.learned ?? '');
        setLoadedToday(today);
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : 'Could not load your learning journal');
        // Still seed the editable fields (blank) so a briefly-failing
        // history endpoint doesn't wedge the form.
        setLoadedToday(today);
      }
    })();
    return () => { cancelled = true; };
  }, [today]);

  const save = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await dayApi.updateReview(today, { next_focus: nextFocus, learned });
      setNextFocus(saved.next_focus);
      setLearned(saved.learned);
      setHistory((prev) => {
        const rest = prev.filter((r) => r.date !== today);
        return [saved, ...rest].slice(0, 7);
      });
      setNotice('Journal saved.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save your journal entry');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="card" style={styles.card} data-testid="learning-journal-card">
      <h3 style={styles.title}>📓 Learning journal</h3>
      <p style={styles.sub}>What you learned, day by day</p>

      {error && (
        <div className="notice notice-error" style={{ marginTop: '0.6rem' }} data-testid="journal-error">
          {error}
        </div>
      )}

      <div style={styles.subBlock}>RECENT DAYS</div>
      {history.length === 0 ? (
        <p style={styles.empty}>No reviews yet — close your first day below and it will appear here.</p>
      ) : (
        history.map((r) => (
          <div key={r.date} style={styles.row} data-testid={`journal-entry-${r.date}`}>
            <span style={{ ...styles.chip, background: 'var(--accent-muted)', color: 'var(--accent)' }}>{r.date}</span>
            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {r.summary || '—'}
              {r.next_focus ? ` · 🎯 ${r.next_focus}` : ''}
              {r.learned ? ` · 💡 ${r.learned}` : ''}
            </span>
            {r.edited && (
              <span style={{ ...styles.chip, background: 'var(--success-muted)', color: 'var(--success)' }}>edited</span>
            )}
          </div>
        ))
      )}

      <div style={styles.subBlock}>TODAY ({today})</div>
      <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-secondary)', marginBottom: '0.25rem' }} htmlFor="journal-next-focus">
        Next focus
      </label>
      <input
        id="journal-next-focus"
        data-testid="journal-next-focus"
        style={styles.input}
        value={nextFocus}
        maxLength={400}
        disabled={loadedToday !== today || saving}
        onChange={(e) => setNextFocus(e.target.value)}
        placeholder="What matters most tomorrow?"
      />
      <label style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-secondary)', margin: '0.6rem 0 0.25rem' }} htmlFor="journal-learned">
        What I learned
      </label>
      <textarea
        id="journal-learned"
        data-testid="journal-learned"
        style={{ ...styles.input, minHeight: '3.2rem', resize: 'vertical' }}
        value={learned}
        maxLength={800}
        disabled={loadedToday !== today || saving}
        onChange={(e) => setLearned(e.target.value)}
        placeholder="One thing that stuck today…"
      />
      <div style={{ marginTop: '0.6rem', display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          data-testid="journal-save"
          disabled={loadedToday !== today || saving}
          onClick={() => void save()}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        {notice && <span style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>{notice}</span>}
      </div>
    </div>
  );
};
