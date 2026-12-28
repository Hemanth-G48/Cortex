import { Badge } from '../../design/ui';

interface StatusBadgeProps {
  active: boolean;
}

/** Active / Pending status badge for the catalog admin (words plus icon, never colour alone). */
export const StatusBadge = ({ active }: StatusBadgeProps) =>
  active ? <Badge tone="success">Active</Badge> : <Badge tone="warning">Pending</Badge>;
