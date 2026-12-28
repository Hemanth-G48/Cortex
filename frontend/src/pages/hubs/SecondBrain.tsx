import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// All six tabs are migrated, header-less tabs (F1: library..graph, F2: writer, reading).
const panels = definePanels([
  { id: 'library', legacy: false, load: named(() => import('../KnowledgeBase'), 'KnowledgeBase') },
  { id: 'notes', legacy: false, load: named(() => import('../Notes'), 'Notes') },
  { id: 'search', legacy: false, load: named(() => import('../VaultSearch'), 'VaultSearch') },
  { id: 'graph', legacy: false, load: named(() => import('../KnowledgeGraph'), 'KnowledgeGraph') },
  { id: 'writer', legacy: false, load: named(() => import('../Writer'), 'Writer') },
  { id: 'reading', legacy: false, load: named(() => import('../Reading'), 'Reading'), views: { gaps: named(() => import('../BookGapReader'), 'BookGapReader') } },
]);

export const SecondBrainHub = () => <Hub id="second-brain" panels={panels} />;
