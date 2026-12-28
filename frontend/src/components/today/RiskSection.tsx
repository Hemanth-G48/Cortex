import { useId, useState, type FormEvent } from 'react';
import { endpoints, type IntelRiskItem } from '../../services/api';
import { useRisk, errorMessage } from '../../hooks/useIntel';
import { Badge, Button, DateInput, Dialog, Field, Textarea, type Tone } from '../../design/ui';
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

const TIER_TEXT: Record<IntelRiskItem['tier'], { label: string; help: string; tone: Tone }> = {
  risk: { label: 'Risk', help: 'Met the rule gate on the labelled set', tone: 'danger' },
  watch: { label: 'Watch', help: 'Shown for attention, not gated', tone: 'warning' },
};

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
        title="Academic risk"
        sub="Evidence versus estimate, labelled"
        status={risk.status}
        hasData={risk.data !== null}
        isEmpty={items.length === 0}
        emptyText="No academic risk flagged. Risks appear only when deadline, revision or preparation evidence says so."
        onRetry={risk.reload}
        footer={
          <>
            {actionError && <p role="alert" className="md-note is-error">{actionError}</p>}
            {notice && <p role="status" className="md-note">{notice}</p>}
          </>
        }
      >
        <ul className="md-list">
          {items.map((item) => {
            const tier = TIER_TEXT[item.tier];
            return (
              <li key={item.id} data-testid={`risk-${item.id}`} className="md-item">
                <div className="md-item-head">
                  <span title={tier.help}><Badge tone={tier.tone}>{tier.label}</Badge></span>
                  <Badge tone="info" icon={false}>{KIND_LABEL[item.kind] ?? item.kind}</Badge>
                  <strong className="md-item-title">{item.title}</strong>
                </div>
                {/* The repeated evidence/facts, factors and estimate lines collapse by default. */}
                <details className="md-more">
                  <summary className="md-more-toggle">Evidence, factors and estimate</summary>
                  <div className="md-meta">{tier.help}</div>

                  <div className="md-label">Evidence (facts)</div>
                  <ul className="md-ul">
                    {item.evidence.map((f, i) => (
                      <li key={`${f.source}-${i}`}>{f.label}: {f.value} <span className="md-meta">({f.source})</span></li>
                    ))}
                  </ul>

                  {item.factors.length > 0 && (
                    <>
                      <div className="md-label">Factors</div>
                      <ul className="md-ul">
                        {item.factors.map((f, i) => (
                          <li key={`${f.name}-${i}`}>{f.name}: {String(f.value)} (weight {f.weight})</li>
                        ))}
                      </ul>
                    </>
                  )}

                  {item.prediction && (
                    <div className="md-item-line">
                      <strong>Estimate</strong> ({item.prediction.method_id}): {item.prediction.statement}
                    </div>
                  )}

                  <div className="md-item-meta">
                    <span>Freshness: {item.freshness}</span>
                    <span>Confidence {Math.round(item.confidence * 100)}%</span>
                    {item.corrected && <span>Corrected by you</span>}
                  </div>
                </details>

                <div className="md-item-actions">
                  <Button size="sm" variant="ghost" aria-label={`Correct ${item.title}`} onClick={() => setCorrecting(item)}>
                    Correct
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Dismiss risk ${item.title}`}
                    disabled={busyId === item.id}
                    onClick={() => void dismiss(item)}
                  >
                    {busyId === item.id ? 'Dismissing…' : 'Dismiss'}
                  </Button>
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

// Dialog restores focus to the Correct button when it closes (Modal handles this).
const CorrectRiskDialog = ({ item, onClose, onSaved }: {
  item: IntelRiskItem;
  onClose: () => void;
  onSaved: (msg: string) => void;
}) => {
  const formId = useId();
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
    <Dialog
      open
      title={`Correct: ${item.title}`}
      onClose={onClose}
      busy={saving}
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button size="sm" variant="primary" type="submit" form={formId} loading={saving}>{saving ? 'Saving…' : 'Save correction'}</Button>
        </>
      }
    >
      <form id={formId} className="md-form" onSubmit={(e) => void submit(e)} aria-label="Correct risk">
        <Field label="Your note (required)">
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} autoFocus />
        </Field>
        <Field label="Corrected due date (optional)">
          <DateInput value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </Field>
        {error && <p role="alert" className="md-note is-error">{error}</p>}
      </form>
    </Dialog>
  );
};
