import { Link } from 'react-router-dom';
import { Button } from '../../design/ui';
import { Plus } from '../../design/icons';

interface Props {
  onCreate: (kind: 'good' | 'bad') => void;
}

/** Quick actions: create a good or bad habit, or open the database. */
export const HtQuickActions = ({ onCreate }: Props) => (
  <section className="ht-card" aria-labelledby="ht-qa-title">
    <h2 id="ht-qa-title" className="ds-title-card">Quick Actions</h2>
    <div className="ht-qa-grid">
      <Button variant="secondary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={() => onCreate('good')}>New Good Habit</Button>
      <Button variant="secondary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={() => onCreate('bad')}>New Bad Habit</Button>
      <Link to="/settings?tab=data" className="ds-btn ds-btn-secondary ds-btn-md">Database</Link>
    </div>
  </section>
);
