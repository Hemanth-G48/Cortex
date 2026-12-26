import { useId, useState, type FormEvent } from 'react';
import { endpoints, type IntelRiskItem } from '../../services/api';
import { useRisk, errorMessage } from '../../hooks/useIntel';
import { Modal } from '../shared/Modal';
import { SectionFrame } from './SectionFrame';

// Callers: pages/Today.tsx (full view). Reads GET /api/kb/risk once through useRisk.
// No existing academic-risk component exists (grep: none).

const KIND_LABEL: Record<string, string> = {
  deadline_approaching: 'Deadline approaching',
  deadline_overdue: 'Deadline overdue',
  revision_needed: 'Revision needed',
  prep_gap: 'Preparation gap',
  unrealistic_schedule: 'Schedule not realistic',
};

const TIER_TEXT: Record<IntelRiskItem['tier'], { label: string; help: string; color: string; bg: string }> = {
  risk: { label: 'Risk', help: 'Met the rule gate on the labelled set', color: 'var(--danger)', bg: 'var(--danger-muted)' },
  watch: { label: 'Watch', help: 'Shown for attention, not gated', color: 'var(--warning)', bg: 'var(--warning-muted)' },
};

const chip = { fontSize: '0.6rem', fontWeight: 700, textTransform: 'uppercase' as const, letterSpacing: '0.04em', padding: '0.1rem 0.45rem', borderRadius: 999 };
const label = { fontSize: '0.66rem', color: 'var(--text-muted)', textTransform: 'uppercase' as const, letterSpacing: '0.05em', marginTop: '0.35rem' };
const cardStyle = { border: '1px solid var(--border)', borderRadius: 10, padding: '0.6rem 0.75rem', marginTop: '0.5rem' };

export const RiskSection = () => {
  const risk = useRisk();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [correcting, setCorrecting] = useState<IntelRiskItem | null>(null);
  const items = risk.data?.items ?? [];

  const dismiss = async (item: IntelRiskItem) => {
    setBusyId(item.id);
    setActionError(null);
    setNotice(null);
    try {
      await endpoints.intel.riskDismiss(item.id);
      setNotice(`Dismissed “${item.title}”.`);
      risk.reload();
    } catch (e) {
      setActionError(`Could not dismiss this risk. ${errorMessage(e, 'Try again.')}`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <SectionFrame
        testId="today-risk"
        title="⚠️ Academic risk"
        sub="Evidence vs estimate, labelled"
        status={risk.status}
        hasData={risk.data !== null}
        isEmpty={items.length === 0}
        emptyText="No academic risk flagged. Risks appear only when deadline, revision or preparation evidence says so."
        onRetry={risk.reload}
        footer={
          <>
            {actionError && <p role="alert" style={{ fontSize: '0.74rem', color: 'var(--danger)', margin: '0.4rem 0' }}>{actionError}</p>}
            {notice && <p role="status" style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', margin: '0.4rem 0' }}>{notice}</p>}
          </>
        }
      >
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {items.map((item) => {
            const tier = TIER_TEXT[item.tier];
            return (
              <li key={item.id} data-testid={`risk-${item.id}`} style={cardStyle}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                  <span style={{ ...chip, background: tier.bg, color: tier.color }} title={tier.help}>{tier.label}</span>
                  <span style={{ ...chip, background: 'var(--info-muted)', color: 'var(--info)' }}>{KIND_LABEL[item.kind] ?? item.kind}</span>
                  <strong style={{ fontSize: '0.8rem', flex: 1 }}>{item.title}</strong>
                </div>
                <div style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>{tier.help}</div>

                <div style={label}>Evidence (facts)</div>
                <ul style={{ margin: '0.15rem 0 0', paddingLeft: '1rem', fontSize: '0.72rem' }}>
                  {item.evidence.map((f, i) => (
                    <li key={`${f.source}-${i}`}>{f.label}: {f.value} <span style={{ color: 'var(--text-muted)' }}>({f.source})</span></li>
                  ))}
                </ul>

                {item.factors.length > 0 && (
                  <>
                    <div style={label}>Factors</div>
                    <ul style={{ margin: '0.15rem 0 0', paddingLeft: '1rem', fontSize: '0.72rem' }}>
                      {item.factors.map((f, i) => (
                        <li key={`${f.name}-${i}`}>{f.name}: {String(f.value)} (weight {f.weight})</li>
                      ))}
                    </ul>
                  </>
                )}

                {item.prediction && (
                  <div style={{ fontSize: '0.72rem', marginTop: '0.35rem' }}>
                    <strong>Estimate</strong> ({item.prediction.method_id}): {item.prediction.statement}
                  </div>
                )}

                <div style={{ fontSize: '0.68rem', color: 'var(--text-secondary)', marginTop: '0.35rem', display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                  <span>Freshness: {item.freshness}</span>
                  <span>Confidence {Math.round(item.confidence * 100)}%</span>
                  {item.corrected && <span>Corrected by you</span>}
                </div>

                <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.5rem' }}>
                  <button type="button" className="btn btn-sm btn-ghost" aria-label={`Correct ${item.title}`} onClick={() => setCorrecting(item)}>
                    Correct
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    aria-label={`Dismiss risk ${item.title}`}
                    disabled={busyId === item.id}
                    onClick={() => void dismiss(item)}
                  >
                    {busyId === item.id ? 'Dismissing…' : 'Dismiss'}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </SectionFrame>

      {correcting && (
        <CorrectRiskDialog
          item={correcting}
          onClose={() => setCorrecting(null)}
          onSaved={(msg) => {
            setCorrecting(null);
            setNotice(msg);
            risk.reload();
          }}
        />
      )}
    </>
  );
};

// Modal restores focus to the Correct button when it closes (Modal handles this).
const CorrectRiskDialog = ({ item, onClose, onSaved }: {
  item: IntelRiskItem;
  onClose: () => void;
  onSaved: (msg: string) => void;
}) => {
  const noteId = useId();
  const dueId = useId();
  const [note, setNote] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!note.trim()) {
      setError('Add a short note explaining the correction.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await endpoints.intel.riskCorrect(item.id, { note: note.trim(), due_date: dueDate || undefined });
      onSaved(res.status === 'no_longer_flagged'
        ? `Saved. “${item.title}” is no longer flagged.`
        : `Saved your correction to “${item.title}”.`);
    } catch (err) {
      setError(`Could not save the correction. ${errorMessage(err, 'Try again.')}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={`Correct: ${item.title}`} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} aria-label="Correct risk">
        <label htmlFor={noteId} style={{ display: 'block', fontSize: '0.78rem', marginBottom: '0.3rem' }}>Your note (required)</label>
        <textarea
          id={noteId}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={3}
          style={{ width: '100%' }}
          autoFocus
        />
        <label htmlFor={dueId} style={{ display: 'block', fontSize: '0.78rem', margin: '0.6rem 0 0.3rem' }}>Corrected due date (optional)</label>
        <input id={dueId} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        {error && <p role="alert" style={{ fontSize: '0.74rem', color: 'var(--danger)', marginTop: '0.5rem' }}>{error}</p>}
        <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end', marginTop: '0.8rem' }}>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-sm btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save correction'}</button>
        </div>
      </form>
    </Modal>
  );
};
