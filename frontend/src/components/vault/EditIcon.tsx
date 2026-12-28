import { Button } from '../../design/ui';

interface EditIconProps {
  onClick: () => void;
  title?: string;
}

/** Edit action: a small text button (text, not an emoji, so it themes and reads aloud). Name kept for existing callers. */
export const EditIcon = ({ onClick, title = 'Edit' }: EditIconProps) => (
  <Button variant="ghost" size="sm" aria-label={title} title={title} onClick={onClick}>
    Edit
  </Button>
);
