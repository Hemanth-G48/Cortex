import { useState } from 'react';
import { Button, Dialog, Field, Input } from '../../design/ui';
import '../dashboard/dash.css';

interface SettingsModalProps {
  focusMinutes: number;
  breakMinutes: number;
  onSave: (settings: { focusMinutes: number; breakMinutes: number }) => void;
  onClose: () => void;
}

const FORM_ID = 'pomodoro-settings-form';

/** Settings dialog for pomodoro timer durations. Mounted only while open (the caller conditionally renders it). */
export const SettingsModal = ({ focusMinutes, breakMinutes, onSave, onClose }: SettingsModalProps) => {
  const [focus, setFocus] = useState(String(focusMinutes));
  const [brk, setBrk] = useState(String(breakMinutes));

  const handleSave = () => {
    const f = Math.max(1, Math.min(120, Number(focus) || 25));
    const b = Math.max(1, Math.min(30, Number(brk) || 5));
    onSave({ focusMinutes: f, breakMinutes: b });
    onClose();
  };

  return (
    <Dialog
      open
      title="Timer Settings"
      size="sm"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={FORM_ID}>Save</Button>
        </>
      }
    >
      <form id={FORM_ID} className="md-form" onSubmit={(e) => { e.preventDefault(); handleSave(); }}>
        <Field label="Focus duration (min)" help="1 to 120 minutes">
          <Input type="number" value={focus} onChange={(e) => setFocus(e.target.value)} min={1} max={120} />
        </Field>
        <Field label="Break duration (min)" help="1 to 30 minutes">
          <Input type="number" value={brk} onChange={(e) => setBrk(e.target.value)} min={1} max={30} />
        </Field>
      </form>
    </Dialog>
  );
};
