import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// F1: Library, Notes, Search and Graph are migrated, header-less tabs. Writer and Reading (F2) still render their old pages.
const panels = definePanels([
  { id: 'library', legacy: false, load: named(() => import('../KnowledgeBase'), 'KnowledgeBase') },
  { id: 'notes', legacy: false, load: named(() => import('../Notes'), 'Notes') },
  { id: 'search', legacy: false, load: named(() => import('../VaultSearch'), 'VaultSearch') },
  { id: 'graph', legacy: false, load: named(() => import('../KnowledgeGraph'), 'KnowledgeGraph') },
  { id: 'writer', load: named(() => import('../Writer'), 'Writer') },
  { id: 'reading', load: named(() => import('../Reading'), 'Reading'), views: { gaps: named(() => import('../BookGapReader'), 'BookGapReader') } },
]);

export const SecondBrainHub = () => <Hub id="second-brain" panels={panels} />;
