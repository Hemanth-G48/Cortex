import { useEffect, useState } from 'react';
import { dayApi, type DayReview } from '../../services/api';
import { Badge, Button, Field, Input, Textarea } from '../../design/ui';
import '../dashboard/dash.css';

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

  const locked = loadedToday !== today || saving;

  return (
    <section className="md-card" data-testid="learning-journal-card" aria-label="Learning journal">
      <div className="md-card-head">
        <div>
          <h2 className="md-card-title">Learning journal</h2>
          <p className="md-card-sub">What you learned, day by day</p>
        </div>
      </div>

      {error && (
        <div className="notice notice-error" data-testid="journal-error" role="alert">
          {error}
        </div>
      )}

      <div className="md-label">Recent days</div>
      {history.length === 0 ? (
        <p className="md-empty">No reviews yet — close your first day below and it will appear here.</p>
      ) : (
        <ul className="md-list">
          {history.map((r) => (
            <li key={r.date} className="md-row" data-testid={`journal-entry-${r.date}`}>
              <Badge tone="primary" icon={false}>{r.date}</Badge>
              <span className="md-row-main">
                {r.summary || '—'}
                {r.next_focus ? ` · Next: ${r.next_focus}` : ''}
                {r.learned ? ` · Learned: ${r.learned}` : ''}
              </span>
              {r.edited && <Badge tone="success">edited</Badge>}
            </li>
          ))}
        </ul>
      )}

      <div className="md-label">Today ({today})</div>
      <div className="md-form">
        <Field label="Next focus">
          <Input
            data-testid="journal-next-focus"
            value={nextFocus}
            maxLength={400}
            disabled={locked}
            onChange={(e) => setNextFocus(e.target.value)}
            placeholder="What matters most tomorrow?"
          />
        </Field>
        <Field label="What I learned">
          <Textarea
            data-testid="journal-learned"
            rows={3}
            value={learned}
            maxLength={800}
            disabled={locked}
            onChange={(e) => setLearned(e.target.value)}
            placeholder="One thing that stuck today…"
          />
        </Field>
        <div className="md-card-foot">
          <Button size="sm" variant="primary" data-testid="journal-save" disabled={locked} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
          {notice && <span role="status" className="md-meta">{notice}</span>}
        </div>
      </div>
    </section>
  );
};
