import { Button, SectionHeader } from '../../design/ui';
import type { WeightGoal } from '../../services/api';
import type { VaultNote } from '../../hooks/useFitnessHubData';

interface Props {
  weightGoal: WeightGoal | null;
  onEdit?: () => void;
  /** Vault notes about weight goals (defect #85). */
  vaultNotes?: VaultNote[];
}

/** Sidebar weight goal: initial, current and target with a progress bar; "Update" reopens the form. */
export const FhWeightGoal = ({ weightGoal, onEdit, vaultNotes = [] }: Props) => {
  if (!weightGoal || weightGoal.current === null) {
    return (
      <section className="fh-card" aria-label="Weight goal">
        <SectionHeader title="Weight goal" level={3} />
        <p className="fh-muted">No weight goal set yet.</p>
        {onEdit && <Button size="sm" variant="secondary" onClick={onEdit}>Set goal</Button>}
      </section>
    );
  }
  const { initial, current, target, percent } = weightGoal;
  return (
    <section className="fh-card" aria-label="Weight goal" id="weight">
      <SectionHeader title="Weight goal" level={3} />
      <dl className="fh-facts">
        <div><dt>Initial</dt><dd>{initial} kg</dd></div>
        <div><dt>Current</dt><dd>{current} kg</dd></div>
        <div><dt>Target</dt><dd>{target} kg</dd></div>
      </dl>
      <progress className="fh-progress" max={100} value={percent} aria-label="Weight goal progress" />
      <p className="fh-muted">{percent}% to goal</p>
      {vaultNotes.length > 0 && <p className="fh-muted" title={vaultNotes[0].snippet}>Vault note: {vaultNotes[0].title}</p>}
      {onEdit && <Button size="sm" variant="secondary" fullWidth onClick={onEdit}>Update</Button>}
    </section>
  );
};
