import { useNavigate } from 'react-router-dom';
import { Button } from '../../design/ui';
import './quest-centre.css';

// Each action opens the create dialog on the tab that owns it (`?new=1`), or the life-area planner.
const ACTIONS: { label: string; to: string }[] = [
  { label: 'New quest', to: '/quest-centre?tab=quests&new=1' },
  { label: 'New mission', to: '/quest-centre?tab=missions&new=1' },
  { label: 'New reward', to: '/quest-centre?tab=rewards&new=1' },
  { label: 'Life areas', to: '/life-planner?tab=areas' },
];

export const QuickActionsQC = () => {
  const navigate = useNavigate();
  return (
    <section className="qc-card" aria-label="Quick actions">
      <h2 className="qc-card-title">Quick actions</h2>
      <div className="qc-actions-grid">
        {ACTIONS.map((a) => (
          <Button key={a.to} variant="secondary" onClick={() => navigate(a.to)}>{a.label}</Button>
        ))}
      </div>
    </section>
  );
};
