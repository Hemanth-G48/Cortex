import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

import { ErrorBoundary } from '../../components/shared/ErrorBoundary';
import { CrashFallback } from '../../components/shared/CrashFallback';

// E4: both panels are header-less; the hub's Page renders the single h1 and the header actions.
const panels = definePanels([
  { id: 'plans', load: named(() => import('../StudyPlans'), 'StudyPlans'), legacy: false },
  { id: 'paths', load: named(() => import('../LearningPlanner'), 'LearningPlanner'), legacy: false,
    wrap: (panel) => (
      <ErrorBoundary
        resetKey="learning-planner"
        fallback={(error, reset) => (
          <div className="page-section" data-testid="learning-planner-error-boundary">
            <CrashFallback title="The Learning Path Planner failed to render." error={error} onRetry={reset} />
          </div>
        )}
      >
        {panel}
      </ErrorBoundary>
    ) },
]);

export const StudyPlannerHub = () => <Hub id="study-planner" panels={panels} />;
