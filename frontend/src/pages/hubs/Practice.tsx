import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Every tab is a migrated, header-less panel (G2); the hub's Page renders the single h1.
const panels = definePanels([
  { id: 'practice', load: named(() => import('../Practice'), 'Practice'), legacy: false },
  { id: 'mocks', load: named(() => import('../Mocks'), 'Mocks'), legacy: false },
  { id: 'quiz', load: named(() => import('../Quiz'), 'Quiz'), legacy: false },
  { id: 'interview', load: named(() => import('../Interview'), 'Interview'), legacy: false },
  { id: 'flashcards', load: named(() => import('../Flashcards'), 'Flashcards'), legacy: false },
  { id: 'review', load: named(() => import('../FlashcardReview'), 'FlashcardReview'), legacy: false },
]);

export const PracticeHub = () => <Hub id="practice" panels={panels} />;
