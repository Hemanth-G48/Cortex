import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Hub stub (C1): every tab renders its existing page, so each old URL works from day one.
// Owner F1 replaces a panel with its migrated, header-less component and clears `legacy`.
const panels = definePanels([
  { id: 'library', load: named(() => import('../KnowledgeBase'), 'KnowledgeBase') },
  { id: 'notes', load: named(() => import('../Notes'), 'Notes') },
  { id: 'search', load: named(() => import('../VaultSearch'), 'VaultSearch') },
  { id: 'graph', load: named(() => import('../KnowledgeGraph'), 'KnowledgeGraph') },
  { id: 'writer', load: named(() => import('../Writer'), 'Writer') },
  { id: 'reading', load: named(() => import('../Reading'), 'Reading'), views: { gaps: named(() => import('../BookGapReader'), 'BookGapReader') } },
]);

export const SecondBrainHub = () => <Hub id="second-brain" panels={panels} />;
