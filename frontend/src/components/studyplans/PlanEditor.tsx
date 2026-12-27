import { Button, DateInput, Field, Input, Textarea } from '../../design/ui';
import { Plus, Trash2 } from '../../design/icons';
import type { StudyPlanWeek } from '../../services/api';
import type { Draft } from './helpers';

interface Props {
  draft: Draft;
  onChange: (next: Draft) => void;
  onSave: () => void;
  onCancel: () => void;
  saving: boolean;
  dirty: boolean;
  subjectError?: string;
}

/** Edits one plan. The PUT replaces the stored plan, so the page sends `{...week}` for untouched weeks. */
export const PlanEditor = ({ draft, onChange, onSave, onCancel, saving, dirty, subjectError }: Props) => {
  const setWeek = (i: number, patch: Partial<StudyPlanWeek>) =>
    onChange({ ...draft, weeks: draft.weeks.map((w, idx) => (idx === i ? { ...w, ...patch } : w)) });
  const addWeek = () => onChange({ ...draft, weeks: [...draft.weeks, { week: draft.weeks.length + 1, topic: '', tasks: [] }] });
  const removeWeek = (i: number) =>
    onChange({ ...draft, weeks: draft.weeks.filter((_, idx) => idx !== i).map((w, idx) => ({ ...w, week: idx + 1 })) });

  return (
    <form className="sp-editor" onSubmit={(e) => { e.preventDefault(); onSave(); }} noValidate>
      <div className="sp-editor-head">
        <Field label="Subject" required error={subjectError}>
          <Input value={draft.subject} onChange={(e) => onChange({ ...draft, subject: e.target.value })} placeholder="Subject" maxLength={200} />
        </Field>
        <Field label="Exam date">
          <DateInput value={draft.examDate} onChange={(e) => onChange({ ...draft, examDate: e.target.value })} />
        </Field>
      </div>
      <ol className="sp-weeks" aria-label="Weeks being edited">
        {draft.weeks.map((w, i) => (
          <li key={i} className="sp-week">
            <div className="sp-week-edit-head">
              <Field label={`Week ${w.week} topic`}>
                <Input value={w.topic} onChange={(e) => setWeek(i, { topic: e.target.value })} placeholder="Week topic" />
              </Field>
              <Button size="sm" variant="ghost" leadingIcon={<Trash2 size={14} />} onClick={() => removeWeek(i)} aria-label={`Remove week ${w.week}`}>
                Remove
              </Button>
            </div>
            <Field label={`Week ${w.week} tasks`} help="One task per line. Blank lines are dropped when you save.">
              <Textarea value={w.tasks.join('\n')} onChange={(e) => setWeek(i, { tasks: e.target.value.split('\n') })} rows={Math.max(3, w.tasks.length)} placeholder="Tasks, one per line" />
            </Field>
          </li>
        ))}
      </ol>
      <div className="sp-savebar">
        <Button variant="ghost" size="sm" leadingIcon={<Plus size={14} />} onClick={addWeek} disabled={saving}>Add week</Button>
        <span className="sp-savebar-note" role="status">{dirty ? 'You have unsaved changes.' : 'No changes yet.'}</span>
        <Button variant="ghost" onClick={onCancel} disabled={saving}>Cancel</Button>
        <Button variant="primary" type="submit" loading={saving}>{saving ? 'Saving…' : 'Save'}</Button>
      </div>
    </form>
  );
};
