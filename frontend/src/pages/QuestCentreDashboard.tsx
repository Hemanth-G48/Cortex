import { useEffect, useRef } from 'react';
import { Button, Skeleton } from '../design/ui';
import { RefreshCw } from '../design/icons';
import { useRequest } from '../data/useRequest';
import { invalidate } from '../data/cache';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { useToast } from '../hooks/useToast';
import { endpoints } from '../services/api';
import { StatusWindowWidget } from '../components/questcentre/StatusWindowWidget';
import { ProgressBarsQC } from '../components/shared/widgets/ProgressBarsQC';
import { QuickActionsQC } from '../components/questcentre/QuickActionsQC';
import { PriorityWindow } from '../components/questcentre/PriorityWindow';
import { PomodoroWidget } from '../components/shared/widgets/PomodoroWidget';
import { LifeAreasGridQC } from '../components/questcentre/LifeAreasGridQC';
import '../components/questcentre/quest-centre.css';

const CardSkeleton = ({ rows = 3 }: { rows?: number }) => (
  <div className="qc-card qc-skeleton" aria-busy="true">
    <Skeleton height="1.25rem" width="40%" />
    {Array.from({ length: rows }, (_, i) => <Skeleton key={i} height="1rem" />)}
  </div>
);



/**
 * Quest Centre overview: who you are (status window), how far along (progress), what matters now
 * (priority window), life areas, and the timer. Each source loads on its own, so one failure leaves
 * the rest of the page working. Quests, missions and rewards live on their own tabs.
 */
export const QuestCentreDashboard = () => {
  const { toast } = useToast();
  const status = useRequest(['quest-centre', 'status-window'], () => endpoints.questCentre.statusWindow());
  const progress = useRequest(['quest-centre', 'progress'], () => endpoints.questCentre.progress());
  const priority = useRequest(['quest-centre', 'priority-window'], () => endpoints.questCentre.priorityWindow());
  const areas = useRequest(['quest-centre', 'life-areas'], () => endpoints.questCentre.lifeAreas());

  usePageActions(
    <Button variant="secondary" leadingIcon={<RefreshCw size={16} aria-hidden="true" />} onClick={() => invalidate(['quest-centre'])}>Refresh</Button>,
  );

  // Level-up toast: fire whenever a refresh shows a higher level than the one already on screen.
  const prevLevel = useRef<number | null>(null);
  const level = status.data?.character?.level ?? null;
  useEffect(() => {
    if (level == null) return;
    if (prevLevel.current != null && level > prevLevel.current) toast(`Level up: you reached level ${level}`, 'success');
    prevLevel.current = level;
  }, [level, toast]);

  return (
    <div className="qc-page">
      <div className="qc-overview">
        <div className="qc-col">
          <PageState request={status} what="status window" isEmpty={() => false} skeleton={<CardSkeleton rows={4} />}>
            {(d) => <StatusWindowWidget statusWindow={d} onXpRefresh={() => invalidate(['quest-centre'])} />}
          </PageState>
          <PageState request={priority} what="priority window" isEmpty={() => false} skeleton={<CardSkeleton rows={4} />}>
            {(d) => <PriorityWindow priority={d} />}
          </PageState>
          <PageState request={areas} what="life areas" isEmpty={() => false} skeleton={<CardSkeleton />}>
            {(d) => <LifeAreasGridQC areas={d} onChanged={() => invalidate(['quest-centre'])} />}
          </PageState>
        </div>
        <div className="qc-col">
          <PageState request={progress} what="progress" isEmpty={() => false} skeleton={<CardSkeleton />}>
            {(d) => <ProgressBarsQC progress={d} />}
          </PageState>
          <QuickActionsQC />
          <PomodoroWidget />
        </div>
      </div>
    </div>
  );
};
