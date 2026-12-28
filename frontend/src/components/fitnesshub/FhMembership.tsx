import { Badge, SectionHeader } from '../../design/ui';
import type { Membership } from '../../services/api';

interface Props {
  membership: Membership | null;
}

/** Sidebar membership card: read-only. The API only reads membership, so nothing here pretends to edit it. */
export const FhMembership = ({ membership }: Props) => {
  const days = membership?.days_to_payment ?? null;
  return (
    <section className="fh-card" aria-label="Membership">
      <SectionHeader title="Membership" level={3} />
      {!membership ? (
        <p className="fh-muted">No membership on file.</p>
      ) : (
        <>
          <dl className="fh-facts">
            <div><dt>Status</dt><dd><Badge tone={membership.membership_status === 'Active' ? 'success' : 'warning'}>{membership.membership_status}</Badge></dd></div>
            <div><dt>Next payment</dt><dd>{membership.next_payment_date ?? '—'}</dd></div>
          </dl>
          {days !== null && <p className="fh-muted">Next payment is in <strong>{days}</strong> day{days === 1 ? '' : 's'}.</p>}
        </>
      )}
    </section>
  );
};
