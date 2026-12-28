import { Button, EmptyState } from '../../design/ui';
import type { Material } from '../../services/api';
import { MaterialRow } from './MaterialRow';
import './curriculum.css';

interface MaterialListProps {
  items: Material[];
  /** The active search, so an empty result can say so and offer a way out. */
  query?: string;
  onClearQuery?: () => void;
}

/** Vertical list of material rows with an empty state. */
export const MaterialList = ({ items, query, onClearQuery }: MaterialListProps) => {
  if (items.length === 0) {
    return query ? (
      <EmptyState compact title={`No materials match “${query}”`} action={onClearQuery && <Button onClick={onClearQuery}>Clear search</Button>} />
    ) : (
      <EmptyState compact title="No materials yet" description="Upload a PDF, DOCX, TXT or MD file above to build this unit's library." />
    );
  }
  return (
    <div className="sj-materials">
      {items.map((m) => <MaterialRow key={m.id} material={m} />)}
    </div>
  );
};
