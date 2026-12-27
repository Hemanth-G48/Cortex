import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Hub stub (C1): every tab renders its existing page, so each old URL works from day one.
// Owner G2 replaces a panel with its migrated, header-less component and clears `legacy`.
const panels = definePanels([
  { id: 'practice', load: named(() => import('../Practice'), 'Practice') },
  { id: 'mocks', load: named(() => import('../Mocks'), 'Mocks') },
  { id: 'quiz', load: named(() => import('../Quiz'), 'Quiz') },
  { id: 'interview', load: named(() => import('../Interview'), 'Interview') },
  { id: 'flashcards', load: named(() => import('../Flashcards'), 'Flashcards') },
  { id: 'review', load: named(() => import('../FlashcardReview'), 'FlashcardReview') },
]);

export const PracticeHub = () => <Hub id="practice" panels={panels} />;
