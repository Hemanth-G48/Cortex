import { useState } from 'react';
import { Button, Field, Input, Select, Textarea } from '../../design/ui';
import type { GapGoalInfo } from '../../services/api';
import { parseResourceLines, splitList } from './helpers';

export interface PlanPayload {
  goal: string;
  description?: string;
  resources: { label?: string; url?: string }[];
  known: string[];
  unknown: string[];
  goal_key?: string;
}

interface Props {
  goals: GapGoalInfo[];
  /** Which of the two actions is running (or null). */
  busy: 'discover' | 'generate' | null;
  anyBusy: boolean;
  onDiscover: (p: PlanPayload) => void;
  onGenerate: (p: PlanPayload) => void;
}

/** New learning plan: a goal plus one or more source URLs. Two steps (discover, then roadmap) or one. */
export const NewPlanForm = ({ goals, busy, anyBusy, onDiscover, onGenerate }: Props) => {
  const [goal, setGoal] = useState('');
  const [description, setDescription] = useState('');
  const [resourcesRaw, setResourcesRaw] = useState('');
  const [knownRaw, setKnownRaw] = useState('');
  const [unknownRaw, setUnknownRaw] = useState('');
  const [goalKey, setGoalKey] = useState('');
  const [errors, setErrors] = useState<{ goal?: string; resources?: string }>({});

  const payload = (): PlanPayload | null => {
    const resources = parseResourceLines(resourcesRaw);
    const next = {
      goal: goal.trim() ? undefined : 'Describe your learning goal first.',
      resources: resources.length ? undefined : 'Add at least one source: the learning-path URL (e.g. https://portswigger.net/web-security/learning-paths).',
    };
    setErrors(next);
    if (next.goal || next.resources) return null;
    return { goal: goal.trim(), description: description.trim() || undefined, resources, known: splitList(knownRaw), unknown: splitList(unknownRaw), goal_key: goalKey || undefined };
  };
  const run = (go: (p: PlanPayload) => void) => () => {
    const p = payload();
    if (p) go(p);
  };

  return (
    <section className="lp-card" aria-labelledby="lp-new-title">
      <h2 id="lp-new-title" className="lp-card-title">New learning plan</h2>
      <form className="lp-form" onSubmit={(e) => { e.preventDefault(); run(onGenerate)(); }} noValidate>
        <Field label="Learning goal" error={errors.goal}>
          <Input value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="e.g. Complete all PortSwigger Web Security learning paths" />
        </Field>
        <div className="lp-mono">
          <Field label={<>Source URL — one per line: <code>name | URL</code></>} error={errors.resources}>
            <Textarea
              rows={4}
              value={resourcesRaw}
              onChange={(e) => setResourcesRaw(e.target.value)}
              placeholder={'PortSwigger Academy | https://portswigger.net/web-security/learning-paths\nOWASP Juice Shop | https://owasp.org/www-project-juice-shop/'}
            />
          </Field>
        </div>
        <div className="lp-form-pair">
          <Field label="I already know (comma-separated)">
            <Input value={knownRaw} onChange={(e) => setKnownRaw(e.target.value)} placeholder="HTTP basics, Burp Suite, XSS, CSRF" />
          </Field>
          <Field label="I don't know (comma-separated)">
            <Input value={unknownRaw} onChange={(e) => setUnknownRaw(e.target.value)} placeholder="SSRF, XXE, Deserialization" />
          </Field>
        </div>
        {goals.length > 0 && (
          <Field label="Optional: match a catalog goal (uses your Second Brain evidence)">
            <Select value={goalKey} onChange={(e) => setGoalKey(e.target.value)}>
              <option value="">None</option>
              {goals.map((g) => <option key={g.key} value={g.key} title={g.description}>{g.title}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Optional notes">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. aiming for bug bounty / OSCP" />
        </Field>
        <div className="lp-row">
          <Button disabled={anyBusy && busy !== 'discover'} loading={busy === 'discover'} onClick={run(onDiscover)}>
            {busy === 'discover' ? 'Crawling source…' : 'Discover paths'}
          </Button>
          <Button variant="primary" type="submit" disabled={anyBusy && busy !== 'generate'} loading={busy === 'generate'}>
            {busy === 'generate' ? 'Building roadmap…' : 'Discover + roadmap'}
          </Button>
        </div>
        <p className="lp-hint">
          <strong>Discover paths</strong> shows the real platform structure first, so you can verify it, then you build the roadmap.
          <strong> Discover + roadmap</strong> does both in one step.
        </p>
      </form>
    </section>
  );
};
