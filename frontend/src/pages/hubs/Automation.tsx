import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Automation hub (G3): every tab is header-less content under the hub's Page (one h1).
const panels = definePanels([
  { id: 'health', load: named(() => import('../Workflows'), 'Workflows'), legacy: false },
  { id: 'jobs', load: named(() => import('../automation/Jobs'), 'AutomationJobs'), legacy: false },
  { id: 'agents', load: named(() => import('../automation/AgentRuns'), 'AgentRuns'), legacy: false },
]);

export const AutomationHub = () => <Hub id="automation" panels={panels} />;
