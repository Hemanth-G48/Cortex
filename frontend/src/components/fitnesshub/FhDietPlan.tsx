import { Badge, SectionHeader } from '../../design/ui';
import type { DietPlan } from '../../services/api';
import type { VaultNote } from '../../hooks/useFitnessHubData';

interface Props {
  plans: DietPlan[];
  /** Vault notes about diet/nutrition (defect #85). */
  vaultNotes?: VaultNote[];
}

/** Sidebar diet plans: the active plan is named "Active" in words, not only highlighted. */
export const FhDietPlan = ({ plans, vaultNotes = [] }: Props) => (
  <section className="fh-card" aria-label="Diet plans">
    <SectionHeader title="Diet plans" level={3} />
    {plans.length === 0 ? (
      <p className="fh-muted">No diet plans yet.</p>
    ) : (
      <ul className="fh-diet-list">
        {plans.map((p) => (
          <li key={p.id} className={`fh-diet-item${p.is_active ? ' active' : ''}`}>
            <span>{p.title}</span>
            {p.is_active && <Badge tone="success">Active</Badge>}
          </li>
        ))}
      </ul>
    )}
    {vaultNotes.length > 0 && <p className="fh-muted" title={vaultNotes[0].snippet}>Vault note: {vaultNotes[0].title}</p>}
  </section>
);
