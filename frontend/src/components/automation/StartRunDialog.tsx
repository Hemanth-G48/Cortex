import { useState } from 'react';
import { Button, Dialog, Field, Select, Textarea } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { useOnline } from '../../hooks/useOnline';
import { endpoints } from '../../services/api';
import type { RunCreate, RunOut } from '../../services/api';
import { WORKFLOWS, runStatus } from './automationCentre';
import './automationCentre.css';

interface StartRunDialogProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Start one workflow template: `POST /api/automation/runs` with `{ workflow_key }` or
 * `{ text }` for the natural-language path (RunCreate, P9-A). Never sends a level.
 */
export function StartRunDialog({ open, onClose }: StartRunDialogProps) {
  const online = useOnline();
  const [workflowKey, setWorkflowKey] = useState('');
  const [paramsText, setParamsText] = useState('');
  const [text, setText] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const create = useMutation<RunCreate, RunOut>((body) => endpoints.automation.runs.create(body), {
    invalidate: [['automation']],
    success: (run) => `Run #${run.id} created — ${runStatus(run.status).label}`,
    error: "Couldn't start the run",
  });

  const close = () => {
    if (create.isPending) return;
    setWorkflowKey('');
    setParamsText('');
    setText('');
    setFormError(null);
    onClose();
  };

  const submit = async () => {
    if (!online) return;
    const words = text.trim();
    if (!workflowKey && !words) {
      setFormError('Choose a workflow or describe the run in words.');
      return;
    }
    setFormError(null);
    let body: RunCreate;
    if (workflowKey) {
      const raw = paramsText.trim();
      if (raw) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          setFormError('Parameters must be a JSON object, for example {"date": "2026-12-28"}.');
          return;
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          setFormError('Parameters must be a JSON object, for example {"date": "2026-12-28"}.');
          return;
        }
        body = { workflow_key: workflowKey, params: parsed as Record<string, unknown> };
      } else {
        body = { workflow_key: workflowKey };
      }
    } else {
      body = { text: words };
    }
    const result = await create.mutate(body);
    if (result.ok) close();
  };

  return (
    <Dialog
      open={open}
      title="Start a run"
      description="Starts one of the six fixed workflow templates. Steps that need your approval wait in the Approvals tab."
      onClose={close}
      busy={create.isPending}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={create.isPending}>
            Cancel
          </Button>
          <Button variant="primary" loading={create.isPending} disabled={!online} onClick={() => void submit()}>
            Start run
          </Button>
        </>
      }
    >
      <div className="ac-stack">
        <Field label="Workflow" help="Pick a template, or keep natural language to describe the run instead.">
          <Select
            value={workflowKey}
            onChange={(e) => {
              setWorkflowKey(e.target.value);
              setFormError(null);
            }}
          >
            <option value="">Natural-language request</option>
            {WORKFLOWS.map((w) => (
              <option key={w.key} value={w.key}>
                {w.label}
              </option>
            ))}
          </Select>
        </Field>
        {!workflowKey && (
          <Field
            label="Request"
            help="Plain words; the deterministic intent table maps it to one of the six workflows."
            error={formError ?? undefined}
          >
            <Textarea
              rows={3}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setFormError(null);
              }}
              placeholder="e.g. Plan my day"
            />
          </Field>
        )}
        {workflowKey && (
          <Field
            label="Parameters (JSON, optional)"
            help='Optional template parameters, for example {"date": "2026-12-28"}. Unknown fields are rejected by the server.'
          >
            <Textarea
              rows={3}
              value={paramsText}
              onChange={(e) => {
                setParamsText(e.target.value);
                setFormError(null);
              }}
              placeholder="{}"
            />
          </Field>
        )}
        {workflowKey && formError && (
          <p role="alert" className="ac-error-text">
            {formError}
          </p>
        )}
        {!online && (
          <p role="status" className="ac-hint">
            You're offline — runs can't be started until you reconnect.
          </p>
        )}
      </div>
    </Dialog>
  );
}
