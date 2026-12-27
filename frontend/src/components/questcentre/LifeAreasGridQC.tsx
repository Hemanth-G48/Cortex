import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, Dialog, Field, Input } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { QuestCentreLifeArea } from '../../services/api';
import { QcProgress } from './Progress';
import { XP_KEYS } from './qcData';
import './quest-centre.css';

interface Props {
  areas: QuestCentreLifeArea[];
  onChanged?: () => void;
}

const subline = (a: QuestCentreLifeArea): string | null =>
  a.status === 'Completed' ? 'Completed'
  : a.complete_in_days != null ? `Complete in ${a.complete_in_days} day${a.complete_in_days === 1 ? '' : 's'}`
  : a.target_days != null ? `${a.target_days} day goal`
  : a.goal;

const EditDialog = ({ area, onClose, onSaved }: { area: QuestCentreLifeArea; onClose: () => void; onSaved: () => void }) => {
  const [name, setName] = useState(area.name);
  const [goal, setGoal] = useState(area.goal ?? '');
  const [days, setDays] = useState(area.target_days != null ? String(area.target_days) : '');
  const [submitted, setSubmitted] = useState(false);
  const save = useMutation(
    () => endpoints.lifeAreas.update(area.id, { name: name.trim(), goal: goal.trim() || null, target_days: days ? Number(days) : null }),
    { invalidate: [['life-areas'], ['quest-centre']], success: 'Life area updated', error: "Couldn't update the life area" },
  );
  const nameError = name.trim() ? undefined : 'Enter a name for the life area.';
  const daysError = days === '' || (Number.isInteger(Number(days)) && Number(days) >= 1) ? undefined : 'Target days must be a whole number of 1 or more.';

  const submit = async () => {
    setSubmitted(true);
    if (nameError || daysError || save.isPending) return;
    const res = await save.mutate();
    if (res.ok) { onSaved(); onClose(); }
  };
  return (
    <Dialog
      open
      title="Edit life area"
      onClose={onClose}
      busy={save.isPending}
      footer={<><Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button><Button variant="primary" loading={save.isPending} onClick={() => void submit()}>Save changes</Button></>}
    >
      <form className="qc-form" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="Name" error={submitted ? nameError : undefined}><Input aria-required="true" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Goal"><Input value={goal} onChange={(e) => setGoal(e.target.value)} /></Field>
        <Field label="Target days" error={submitted ? daysError : undefined}><Input type="number" inputMode="numeric" min={1} value={days} onChange={(e) => setDays(e.target.value)} /></Field>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};

/** Life areas with progress, mark-complete and edit. The areas themselves are managed in Life › Areas. */
export const LifeAreasGridQC = ({ areas, onChanged }: Props) => {
  const [editing, setEditing] = useState<QuestCentreLifeArea | null>(null);
  const complete = useMutation((id: number) => endpoints.lifeAreas.complete(id), {
    invalidate: [['life-areas'], ['quest-centre']], success: 'Life area completed', error: "Couldn't complete the life area",
  });

  return (
    <section className="qc-card" aria-label="Life areas">
      <div className="qc-card-head">
        <h2 className="qc-card-title">Life areas</h2>
        <Link to="/life-planner?tab=areas" className="qc-muted">Manage in Life</Link>
      </div>
      {areas.length === 0 ? (
        <p className="qc-note">No life areas yet. Add one in Life › Areas to track it here.</p>
      ) : (
        <ul className="qc-areas">
          {areas.map((a) => {
            const done = a.status === 'Completed';
            return (
              <li key={a.id} className="qc-area">
                <div className="qc-area-head">
                  <h3 className="qc-area-name">{a.name}</h3>
                  <Badge tone={done ? 'success' : a.status === 'In progress' ? 'warning' : 'neutral'}>{a.status}</Badge>
                </div>
                {subline(a) && <p className="qc-card-sub">{subline(a)}</p>}
                <QcProgress value={a.progress_percent || 0} label={a.name} showLabel={false} tone={done ? 'success' : 'primary'} />
                <div className="qc-area-actions">
                  <Button
                    variant={done ? 'ghost' : 'secondary'}
                    size="sm"
                    disabled={done || complete.isPending}
                    aria-label={done ? `${a.name} completed` : `Complete life area ${a.name}`}
                    onClick={async () => { const r = await complete.mutate(a.id); if (r.ok) onChanged?.(); }}
                  >
                    {done ? 'Completed' : 'Complete'}
                  </Button>
                  <Button variant="ghost" size="sm" aria-label={`Edit life area: ${a.name}`} onClick={() => setEditing(a)}>Edit</Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {editing && <EditDialog area={editing} onClose={() => setEditing(null)} onSaved={() => onChanged?.()} />}
    </section>
  );
};
