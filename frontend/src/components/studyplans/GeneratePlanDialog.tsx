import { useId, useState, type FormEvent } from 'react';
import { Button, DateInput, Dialog, Field, Input } from '../../design/ui';

export interface GenerateValues {
  subject: string;
  examDate: string;
}

interface Props {
  open: boolean;
  /** True when the AI provider is reachable: only then a generated plan is saved. */
  aiOnline: boolean;
  /** Still asking the server whether AI is on. */
  aiChecking: boolean;
  busy: boolean;
  onSubmit: (values: GenerateValues) => void;
  onClose: () => void;
}

/** New plan: subject and exam date. The page runs the generation and decides save vs sample preview. */
export const GeneratePlanDialog = ({ open, aiOnline, aiChecking, busy, onSubmit, onClose }: Props) => {
  const formId = useId();
  const [subject, setSubject] = useState('');
  const [examDate, setExamDate] = useState('');
  const [touched, setTouched] = useState(false);
  if (!open) return null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!subject.trim() || busy || aiChecking) return;
    onSubmit({ subject: subject.trim(), examDate });
  };

  return (
    <Dialog
      open
      title="New study plan"
      description="Name the subject and, if you have one, the exam date. Cortex builds a week-by-week plan."
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="primary" type="submit" form={formId} loading={busy} disabled={aiChecking}>
            {busy ? 'Generating…' : aiOnline ? 'Generate plan' : 'Generate sample'}
          </Button>
        </>
      }
    >
      <form id={formId} className="sp-form" onSubmit={submit} noValidate>
        {!aiChecking && !aiOnline && (
          <p className="sp-form-note" role="status">
            AI is offline. A sample plan will be generated and will not be saved.
          </p>
        )}
        <Field label="Subject or topic" required error={touched && !subject.trim() ? 'Enter a subject or topic.' : undefined}>
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject or topic (e.g. Calculus Final)" autoFocus maxLength={200} />
        </Field>
        <Field label="Exam date" help="Optional. Used for the countdown on your plan.">
          <DateInput value={examDate} onChange={(e) => setExamDate(e.target.value)} />
        </Field>
      </form>
    </Dialog>
  );
};
