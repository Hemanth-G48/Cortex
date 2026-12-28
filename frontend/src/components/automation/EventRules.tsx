import { Badge, Button, Table, type Column } from '../../design/ui';
import { useRequest } from '../../data/useRequest';
import { endpoints } from '../../services/api';
import type { EventOut, RuleOut } from '../../services/api';
import { AutomationPanel } from './AutomationPanel';
import { eventScopeType, eventStatus, formatDateTime, formatWord, limitsText } from './automationCentre';
import './automationCentre.css';

interface EventRulesData {
  rules: RuleOut[];
  lastByType: Record<string, EventOut>;
}

interface EventRuleRow {
  rule: RuleOut;
  eventType: string;
  last: EventOut | null;
}

const stamp = (e: EventOut | null | undefined): number => {
  if (!e?.created_at) return 0;
  const ms = Date.parse(e.created_at);
  return Number.isNaN(ms) ? 0 : ms;
};

const loadEventRules = async (): Promise<EventRulesData> => {
  const [allRules, events] = await Promise.all([
    endpoints.automation.rules.list(),
    endpoints.automation.events.list(),
  ]);
  const rules = allRules.filter((r) => r.scope.startsWith('event:'));
  const lastByType: Record<string, EventOut> = {};
  for (const event of events) {
    const prev = lastByType[event.event_type];
    if (!prev || stamp(event) > stamp(prev)) lastByType[event.event_type] = event;
  }
  return { rules, lastByType };
};

/**
 * Event rules (P9-G): the `event:<type>` rules with enabled state, max level, limits and
 * the latest dispatch from the event history (`GET /automation/rules` + `GET /automation/events`).
 */
export function EventRules() {
  const request = useRequest<EventRulesData>(['automation', 'event-rules'], loadEventRules, { staleTime: 5_000 });

  const rows = (request.data?.rules ?? []).map<EventRuleRow>((rule) => {
    const eventType = eventScopeType(rule.scope);
    return { rule, eventType, last: request.data?.lastByType[eventType] ?? null };
  });

  const columns: Column<EventRuleRow>[] = [
    {
      id: 'event',
      header: 'Event',
      cell: (r) => (
        <span>
          <span>{formatWord(r.eventType)}</span>
          <span className="ac-cell-sub ac-mono">{r.eventType}</span>
        </span>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      cell: (r) =>
        r.rule.enabled ? <Badge tone="success">Enabled</Badge> : <Badge tone="neutral">Disabled</Badge>,
    },
    { id: 'level', header: 'Max level', cell: (r) => `L${r.rule.max_level}` },
    { id: 'limits', header: 'Limits', cell: (r) => limitsText(r.rule.limits) },
    {
      id: 'last',
      header: 'Last dispatch',
      cell: (r) => {
        if (!r.last) return <span className="ac-muted">No dispatches yet</span>;
        const st = eventStatus(r.last.status);
        return (
          <span>
            <Badge tone={st.tone}>{st.label}</Badge>
            <span className="ac-cell-sub">{formatDateTime(r.last.created_at)}</span>
          </span>
        );
      },
    },
  ];

  return (
    <AutomationPanel
      title="Event rules"
      description="Event-driven automations dispatch when a matching rule is enabled. Last dispatch is the latest event of that type in the history."
      testId="automation-event-rules"
      request={request}
      what="event rules"
      isEmpty={() => rows.length === 0}
      empty={{
        title: 'No event rules are set',
        description: 'Event rules appear here when the server has triggers configured for deadlines, overdue tasks or schedule changes.',
        action: (
          <Button variant="secondary" onClick={request.reload}>
            Reload event rules
          </Button>
        ),
      }}
    >
      {() => (
        <div className="ac-table">
          <Table<EventRuleRow>
            caption="Event rules table"
            columns={columns}
            rows={rows}
            rowKey={(r) => r.rule.scope}
            density="comfortable"
          />
        </div>
      )}
    </AutomationPanel>
  );
}
