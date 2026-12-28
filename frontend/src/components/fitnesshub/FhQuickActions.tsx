import { Plus } from '../../design/icons';
import { Button, SectionHeader } from '../../design/ui';

export type FhQuickActionKind = 'exercise' | 'expense' | 'muscle-group' | 'habit' | 'weight-goal';

interface Props {
  onCreate: (kind: FhQuickActionKind) => void;
}

const ACTIONS: { label: string; kind: FhQuickActionKind }[] = [
  { label: 'Add Exercise', kind: 'exercise' },
  { label: 'Add Expense', kind: 'expense' },
  { label: 'Add Muscle Group', kind: 'muscle-group' },
  { label: 'New Habit', kind: 'habit' },
  { label: 'Set Weight Goal', kind: 'weight-goal' },
];

/**
 * Sidebar quick actions: every button opens a create form. The old "Membership" action only navigated to the page
 * it was on, and the API has no membership write, so it is gone (membership stays a read-only card).
 */
export const FhQuickActions = ({ onCreate }: Props) => (
  <section className="fh-card" aria-label="Quick actions">
    <SectionHeader title="Quick actions" level={3} />
    <div className="fh-qa-grid">
      {ACTIONS.map((a) => (
        <Button key={a.kind} size="sm" variant="secondary" leadingIcon={<Plus size={14} />} onClick={() => onCreate(a.kind)}>
          {a.label}
        </Button>
      ))}
    </div>
  </section>
);
