import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

import { ErrorBoundary } from '../../components/shared/ErrorBoundary';
import { CrashFallback } from '../../components/shared/CrashFallback';

// Hub stub (C1): every tab renders its existing page, so each old URL works from day one.
// Owner E4 replaces a panel with its migrated, header-less component and clears `legacy`.
const panels = definePanels([
  { id: 'plans', load: named(() => import('../StudyPlans'), 'StudyPlans') },
  { id: 'paths', load: named(() => import('../LearningPlanner'), 'LearningPlanner'),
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
