import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Automation Centre (P9-G): every tab is header-less content under the hub's Page (one h1).
const panels = definePanels([
  { id: 'workflows', legacy: false, load: named(() => import('../../components/automation/WorkflowList'), 'WorkflowList') },
  { id: 'approvals', legacy: false, load: named(() => import('../../components/automation/ApprovalQueue'), 'ApprovalQueue') },
  { id: 'runs', legacy: false, load: named(() => import('../../components/automation/RunList'), 'RunList') },
  { id: 'events', legacy: false, load: named(() => import('../../components/automation/EventsTab'), 'EventsTab') },
  { id: 'audit', legacy: false, load: named(() => import('../../components/automation/AuditHistory'), 'AuditHistory') },
]);

export const AutomationCentreHub = () => <Hub id="automation-centre" panels={panels} />;
