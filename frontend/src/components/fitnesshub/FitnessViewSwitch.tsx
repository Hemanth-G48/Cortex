import { useSearchParams } from 'react-router-dom';
import { Tabs } from '../../design/ui';

/** Dashboard | Workouts: the two halves of the Fitness tab, one control on both (URL: `?tab=fitness[&view=workouts]`). */
export const FitnessViewSwitch = ({ view }: { view: 'dashboard' | 'workouts' }) => {
  const [, setParams] = useSearchParams();
  return (
    <Tabs
      label="Fitness view"
      value={view}
      onChange={(next) => setParams(next === 'workouts' ? { tab: 'fitness', view: 'workouts' } : { tab: 'fitness' })}
      items={[{ id: 'dashboard', label: 'Dashboard' }, { id: 'workouts', label: 'Workouts' }]}
    />
  );
};
