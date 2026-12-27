import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// G1: every tab is a migrated, header-less panel (the hub's Page renders the single h1).
const panels = definePanels([
  { id: 'analytics', load: named(() => import('../Analytics'), 'Analytics'), legacy: false },
  { id: 'health', load: named(() => import('../KbInsights'), 'KbInsights'), legacy: false },
  { id: 'quality', load: named(() => import('../QualityList'), 'QualityList'), legacy: false },
  { id: 'gaps', load: named(() => import('../GapAnalysis'), 'GapAnalysis'), legacy: false },
  { id: 'skills', load: named(() => import('../Skills'), 'Skills'), legacy: false },
]);

export const InsightsHub = () => <Hub id="insights" panels={panels} />;
