import { useState } from 'react';
import { Button } from '../design/ui';
import { Plus } from '../design/icons';
import { usePageActions } from '../app/pageContext';
import { MiniCalendar } from '../components/lifeplanner/MiniCalendar';
import { LifeNavigationGrid } from '../components/lifeplanner/LifeNavigationGrid';
import {
  DailyLogSection, DimensionsSection, GoalsSection, LogFocusDialog, MatrixSection, QuickTasksSection,
} from '../components/lifeplanner/PlannerSections';
import '../components/lifeplanner/life.css';

/** Planner tab of the Life hub (header-less: "Log focus time" lives in the hub header). Each card loads and fails on its own. */
export const LifePlannerDashboard = () => {
  const [logOpen, setLogOpen] = useState(false);
  usePageActions(
    <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={() => setLogOpen(true)}>Log focus time</Button>,
  );

  return (
    <div className="lf-page lf-planner">
      <aside className="lf-rail" aria-label="Today">
        <DailyLogSection />
        <MiniCalendar />
      </aside>
      <div className="lf-main">
        <LifeNavigationGrid />
        <DimensionsSection />
        <QuickTasksSection />
        <GoalsSection />
        <MatrixSection />
      </div>
      <LogFocusDialog open={logOpen} onClose={() => setLogOpen(false)} />
    </div>
  );
};
