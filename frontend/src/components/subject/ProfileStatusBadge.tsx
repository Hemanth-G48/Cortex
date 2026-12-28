import { Badge, type Tone } from '../../design/ui';
import type { SubjectProfileStatus } from '../../services/api';

const TONE: Record<SubjectProfileStatus, Tone> = { proposed: 'warning', confirmed: 'success', rejected: 'danger' };
const LABEL: Record<SubjectProfileStatus, string> = { proposed: 'Proposed', confirmed: 'Confirmed', rejected: 'Rejected' };

/** Syllabus-profile status in words plus the Badge's tone icon: never colour alone. */
export const ProfileStatusBadge = ({ status }: { status: SubjectProfileStatus }) => (
  <Badge tone={TONE[status] ?? 'neutral'}>{LABEL[status] ?? status}</Badge>
);
