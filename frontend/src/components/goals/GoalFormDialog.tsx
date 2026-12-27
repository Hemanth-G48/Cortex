import { useState } from 'react';
import { Button, DateInput, Dialog, Field, Input, Select } from '../../design/ui';
import type { Goal, Habit } from '../../services/api';
import type { GoalInput, useGoalActions } from './goalActions';
import '../taskmanager/tasks.css';

const QUARTERS = ['Q1', 'Q2', 'Q3', 'Q4'];

interface GoalFormDialogProps {
  /** Goal being edited; omit to create. */
  goal?: Goal | null;
  /** Title to start from when creating (a weekly-review suggestion). */
  initialTitle?: string;
  habits: Habit[];
  save: ReturnType<typeof useGoalActions>['save'];
  onClose: () => void;
}

/** The one goal form (create and edit) used by the Goals and Plan tabs. */
export const GoalFormDialog = ({ goal, initialTitle = '', habits, save, onClose }: GoalFormDialogProps) => {
  const [title, setTitle] = useState(goal?.title ?? initialTitle);
  const [quarter, setQuarter] = useState(goal?.quarter ?? 'Q1');
  // Text, not number: Number('') is 0 and a cleared input must not become a year.
  const [yearText, setYearText] = useState(String(goal?.year ?? new Date().getFullYear()));
  const [habitId, setHabitId] = useState(goal?.habit_id != null ? String(goal.habit_id) : '');
  const [targetDate, setTargetDate] = useState(goal?.target_date ?? '');
  const [progressText, setProgressText] = useState(String(Math.round(goal?.progress_percentage ?? 0)));
  const [submitted, setSubmitted] = useState(false);

  const year = Number(yearText);
  const progress = Number(progressText);
  const errors = {
    title: title.trim() ? undefined : 'Enter a title for the goal.',
    year: yearText.trim() !== '' && Number.isInteger(year) && year >= 2000 && year <= 2100 ? undefined : 'Enter a year between 2000 and 2100.',
    progress: progressText.trim() !== '' && Number.isFinite(progress) && progress >= 0 && progress <= 100 ? undefined : 'Progress must be between 0 and 100.',
  };

  const submit = async () => {
    if (save.isPending) return;
    setSubmitted(true);
    if (errors.title || errors.year || errors.progress) return;
    const input: GoalInput = {
      title: title.trim(),
      quarter,
      year,
      habit_id: habitId ? Number(habitId) : null,
      target_date: targetDate || null,
      progress_percentage: progress,
    };
    const res = await save.mutate({ id: goal?.id ?? null, input });
    if (res.ok) onClose();
  };

  return (
    <Dialog
      open
      title={goal ? 'Edit goal' : 'New goal'}
      onClose={onClose}
      busy={save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} loading={save.isPending}>{goal ? 'Save changes' : 'Create goal'}</Button>
        </>
      }
    >
      <form className="tk-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
        <Field label="Goal title" required error={submitted ? errors.title : undefined}>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <div className="tk-form-grid">
          <Field label="Quarter">
            <Select value={quarter} onChange={(e) => setQuarter(e.target.value)}>
              {QUARTERS.map((q) => <option key={q}>{q}</option>)}
            </Select>
          </Field>
          <Field label="Year" error={submitted ? errors.year : undefined}>
            <Input type="number" inputMode="numeric" value={yearText} onChange={(e) => setYearText(e.target.value)} />
          </Field>
          <Field label="Linked habit" help="Progress for a linked habit is shown with the goal.">
            <Select value={habitId} onChange={(e) => setHabitId(e.target.value)}>
              <option value="">No habit</option>
              {habits.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
            </Select>
          </Field>
          <Field label="Target date">
            <DateInput value={targetDate} onChange={(e) => setTargetDate(e.target.value)} />
          </Field>
          <Field label="Progress (%)" error={submitted ? errors.progress : undefined}>
            <Input type="number" inputMode="numeric" min={0} max={100} value={progressText} onChange={(e) => setProgressText(e.target.value)} />
          </Field>
        </div>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};
