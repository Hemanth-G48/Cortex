import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Hub stub (C1): every tab renders its existing page, so each old URL works from day one.
// Owner G1 replaces a panel with its migrated, header-less component and clears `legacy`.
const panels = definePanels([
  { id: 'analytics', load: named(() => import('../Analytics'), 'Analytics') },
  { id: 'health', load: named(() => import('../KbInsights'), 'KbInsights') },
  { id: 'quality', load: named(() => import('../QualityList'), 'QualityList') },
  { id: 'gaps', load: named(() => import('../GapAnalysis'), 'GapAnalysis') },
  { id: 'skills', load: named(() => import('../Skills'), 'Skills') },
]);

export const InsightsHub = () => <Hub id="insights" panels={panels} />;
