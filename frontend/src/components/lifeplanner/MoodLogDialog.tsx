import { useState } from 'react';
import { Button, Dialog, Field, Select, Textarea } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { moodApi, MOODS, type MoodName } from '../../services/api';
import { MOOD_EMOJI } from './lifeData';
import './life.css';

/** Log a mood check-in (POST /api/mood: mood, energy 1-5, optional note). */
export const MoodLogDialog = ({ onClose }: { onClose: () => void }) => {
  const [mood, setMood] = useState<MoodName>('focused');
  const [energy, setEnergy] = useState('3');
  const [note, setNote] = useState('');
  const save = useMutation((d: { mood: MoodName; energy: number; note: string | null }) => moodApi.create(d), {
    invalidate: [['mood']],
    success: 'Mood logged',
    error: "Couldn't log the mood",
  });
  const submit = async () => {
    if (save.isPending) return;
    const res = await save.mutate({ mood, energy: Number(energy), note: note.trim() || null });
    if (res.ok) onClose();
  };
  return (
    <Dialog
      open
      title="Log mood"
      onClose={onClose}
      busy={save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} loading={save.isPending}>Save</Button>
        </>
      }
    >
      <form className="lf-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
        <Field label="Mood">
          <Select value={mood} onChange={(e) => setMood(e.target.value as MoodName)} autoFocus>
            {MOODS.map((m) => <option key={m} value={m}>{MOOD_EMOJI[m] ?? ''} {m}</option>)}
          </Select>
        </Field>
        <Field label="Energy" help="1 is drained, 5 is full of energy.">
          <Select value={energy} onChange={(e) => setEnergy(e.target.value)}>
            {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
          </Select>
        </Field>
        <Field label="Note" help="Optional.">
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};
