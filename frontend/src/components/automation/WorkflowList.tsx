import { useState } from 'react';
import { Button, Field, Select, Switch } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { useRequest } from '../../data/useRequest';
import { useOnline } from '../../hooks/useOnline';
import { endpoints } from '../../services/api';
import type { AutomationCeilingOut, RuleIn, RuleOut } from '../../services/api';
import { AutomationPanel } from './AutomationPanel';
import { StartRunDialog } from './StartRunDialog';
import {
  LEVEL_OPTIONS,
  MAX_LEVEL,
  WORKFLOWS,
  ceilingCap,
  levelLabel,
  workflowScope,
  type WorkflowMeta,
} from './automationCentre';
import './automationCentre.css';

interface WorkflowsData {
  workflows: RuleOut[];
  ceiling: AutomationCeilingOut;
}

interface RuleTarget {
  scope: string;
  label: string;
  body: RuleIn;
}

const loadWorkflows = async (): Promise<WorkflowsData> => {
  const [workflows, ceiling] = await Promise.all([endpoints.automation.workflows(), endpoints.automation.ceiling()]);
  return { workflows, ceiling };
};

/** Saved rule for a workflow, or the least-privilege default (off, L0) when the server has no row yet. */
const ruleFor = (workflows: RuleOut[], w: WorkflowMeta): { rule: RuleOut; stored: boolean } => {
  const scope = workflowScope(w.key);
  const found = workflows.find((r) => r.scope === scope);
  return {
    rule: found ?? { scope, enabled: false, max_level: 0, limits: {}, updated_at: null },
    // GET /workflows returns the least-privilege default shape for every scope (updated_at null)
    // until the owner actually saves a rule; only a saved row counts as stored.
    stored: Boolean(found && found.updated_at !== null),
  };
};

/**
 * Workflows tab (P9-G): the six frozen workflow templates with enable toggle and max-level selector
 * capped by the operator ceiling, the permission settings (ceiling, levels, owner-only rules),
 * and the Start run dialog (POST /automation/runs).
 */
export function WorkflowList() {
  const online = useOnline();
  const [startOpen, setStartOpen] = useState(false);
  const request = useRequest<WorkflowsData>(['automation', 'workflows'], loadWorkflows, { staleTime: 5_000 });
  const update = useMutation<RuleTarget, RuleOut>(({ scope, body }) => endpoints.automation.rules.set(scope, body), {
    invalidate: [['automation']],
    success: (rule, target) => `Saved ${target.label}: ${rule.enabled ? 'enabled' : 'off'}, max ${levelLabel(rule.max_level)}`,
    error: "Couldn't save the workflow rule",
  });

  const save = async (
    w: WorkflowMeta,
    rule: RuleOut,
    patch: Partial<Pick<RuleIn, 'enabled' | 'max_level'>>,
    cap: number,
  ) => {
    const body: RuleIn = {
      enabled: patch.enabled ?? rule.enabled,
      // The server policy caps every tool call at the operator ceiling; saving a level above it
      // is pointless, so every save stores the capped level the selector shows.
      max_level: Math.min(patch.max_level ?? rule.max_level, cap),
      limits: rule.limits,
    };
    await update.mutate({ scope: rule.scope, label: w.label, body });
  };

  return (
    <>
      <AutomationPanel
        title="Workflows"
        description="Six fixed workflow templates. Each rule decides whether its workflow may run and the highest permission level it can use."
        testId="automation-workflows"
        request={request}
        what="workflows"
        isEmpty={(data) => data.workflows.length === 0}
        empty={{
          title: 'No workflows are registered',
          description: 'Workflow templates come from the server registry and none were returned. Reload to check again.',
          action: (
            <Button variant="secondary" onClick={request.reload}>
              Reload workflows
            </Button>
          ),
        }}
        actions={
          <Button variant="primary" disabled={!online} onClick={() => setStartOpen(true)}>
            Start run
          </Button>
        }
      >
        {(data) => {
          const cap = ceilingCap(data.ceiling);
          const levels = LEVEL_OPTIONS.filter((o) => o.value <= cap);
          return (
            <div className="ac-stack">
              <div className="ac-perm" aria-label="Permission settings">
                <h3 className="ds-title-card">Permission settings</h3>
                <p>
                  <strong>Operator ceiling: L{cap}.</strong>{' '}
                  {cap >= MAX_LEVEL
                    ? 'L3 is available for the two reversible L3 candidates.'
                    : 'L3 is hidden until the operator raises AUTOMATION_MAX_LEVEL to 3.'}{' '}
                  The ceiling comes from server configuration; it cannot be changed from the UI.
                </p>
                <ul>
                  {levels.map((o) => (
                    <li key={o.value}>
                      <strong>{o.label}</strong> — {o.description}
                    </li>
                  ))}
                </ul>
                <p>
                  Rules are owner-only settings: no automation tool can change them. Each change saves through{' '}
                  <span className="ac-mono">PUT /api/automation/rules/&lt;scope&gt;</span> and is audited.
                </p>
              </div>

              <ul className="ac-workflow-grid" aria-label="Workflow rules">
                {WORKFLOWS.map((w) => {
                  const { rule, stored } = ruleFor(data.workflows, w);
                  const capped = Math.min(rule.max_level, cap);
                  return (
                    <li key={w.key} className="ac-card ac-card-grid">
                      <div className="ac-card-main">
                        <h3 className="ds-title-card ac-card-title">
                          {w.label} <span className="ac-mono ac-muted">{w.key}</span>
                        </h3>
                        <p className="ac-card-desc">{w.description}</p>
                        <p className="ac-hint">
                          Safe default: {levelLabel(w.defaultLevel)}.{' '}
                          {stored ? `Scope ${rule.scope}.` : 'No saved rule yet, so the least-privilege default is off, L0.'}
                        </p>
                      </div>
                      <div className="ac-card-controls">
                        <Switch
                          label="Enabled"
                          aria-label={`Enable ${w.label}`}
                          checked={rule.enabled}
                          disabled={!online || update.isPending}
                          onChange={(e) => void save(w, rule, { enabled: e.target.checked }, cap)}
                        />
                        <Field
                          label="Max level"
                          help={cap < MAX_LEVEL ? 'L3 is hidden by the operator ceiling.' : undefined}
                        >
                          <Select
                            aria-label={`Max level for ${w.label}`}
                            value={String(capped)}
                            disabled={!online || update.isPending}
                            onChange={(e) => void save(w, rule, { max_level: Number(e.target.value) }, cap)}
                          >
                            {levels.map((o) => (
                              <option key={o.value} value={o.value}>
                                {o.label}
                              </option>
                            ))}
                          </Select>
                        </Field>
                        {rule.max_level > cap && (
                          <p className="ac-warn">
                            Saved level L{rule.max_level} is above the ceiling L{cap}; saving any change will cap it.
                          </p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        }}
      </AutomationPanel>
      <StartRunDialog open={startOpen} onClose={() => setStartOpen(false)} />
    </>
  );
}
