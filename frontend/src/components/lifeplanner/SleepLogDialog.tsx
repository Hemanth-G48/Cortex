import { useState } from 'react';
import { Button, DateInput, Dialog, Field, Input, Select, Textarea } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { SleepLog } from '../../services/api';
import { localIso } from '../../utils/localDate';
import './life.css';

export const QUALITY_LABEL: Record<number, string> = { 1: 'Poor', 2: 'Fair', 3: 'Okay', 4: 'Good', 5: 'Great' };
const SLEEP_KEYS = [['sleep']];

/** Hours between a bedtime and the next wake time, both HH:MM; sleeping past midnight counts as the next day. */
export const sleepHours = (bedtime: string, wake: string): number => {
  const mins = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const diff = mins(wake) - mins(bedtime);
  return (diff <= 0 ? diff + 24 * 60 : diff) / 60;
};

/** Log a night (log = null) or edit one. The date is fixed when editing: the server keeps one log per night. */
export const SleepLogDialog = ({ log, onClose }: { log: SleepLog | null; onClose: () => void }) => {
  const [date, setDate] = useState(log?.date ?? localIso());
  const [bedtime, setBedtime] = useState(log?.bedtime ?? '23:00');
  const [wake, setWake] = useState(log?.wake_time ?? '07:00');
  const [quality, setQuality] = useState(String(log?.quality ?? 3));
  const [notes, setNotes] = useState(log?.notes ?? '');
  const [submitted, setSubmitted] = useState(false);

  const save = useMutation(
    (d: { date: string; bedtime: string; wake_time: string; quality: number; notes: string | null }) =>
      log ? endpoints.sleep.update(log.id, { bedtime: d.bedtime, wake_time: d.wake_time, quality: d.quality, notes: d.notes }) : endpoints.sleep.create(d),
    { invalidate: SLEEP_KEYS, success: log ? 'Sleep log updated' : 'Sleep logged', error: log ? "Couldn't update the sleep log" : "Couldn't log sleep" },
  );

  const dateError = date ? undefined : 'Pick the night you are logging.';
  const bedError = bedtime ? undefined : 'Enter a bedtime.';
  const wakeError = wake ? undefined : 'Enter a wake time.';
  const submit = async () => {
    if (save.isPending) return;
    setSubmitted(true);
    if (dateError || bedError || wakeError) return;
    const res = await save.mutate({ date, bedtime, wake_time: wake, quality: Number(quality), notes: notes.trim() || null });
    if (res.ok) onClose();
  };

  return (
    <Dialog
      open
      title={log ? 'Edit sleep log' : 'Log sleep'}
      description={bedtime && wake ? `About ${sleepHours(bedtime, wake).toFixed(1)} hours in bed.` : undefined}
      onClose={onClose}
      busy={save.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button variant="primary" onClick={() => void submit()} loading={save.isPending}>{log ? 'Save changes' : 'Save'}</Button>
        </>
      }
    >
      <form className="lf-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
        <Field label="Night of" help={log ? 'The date cannot change on an existing log.' : 'The date you went to bed.'} error={submitted ? dateError : undefined}>
          <DateInput value={date} onChange={(e) => setDate(e.target.value)} disabled={!!log} autoFocus={!log} />
        </Field>
        <div className="lf-form-row">
          <Field label="Bedtime" error={submitted ? bedError : undefined}>
            <Input type="time" value={bedtime} onChange={(e) => setBedtime(e.target.value)} />
          </Field>
          <Field label="Wake time" error={submitted ? wakeError : undefined}>
            <Input type="time" value={wake} onChange={(e) => setWake(e.target.value)} />
          </Field>
        </div>
        <Field label="Quality">
          <Select value={quality} onChange={(e) => setQuality(e.target.value)}>
            {[1, 2, 3, 4, 5].map((q) => <option key={q} value={q}>{q} · {QUALITY_LABEL[q]}</option>)}
          </Select>
        </Field>
        <Field label="Notes" help="Optional.">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
};
