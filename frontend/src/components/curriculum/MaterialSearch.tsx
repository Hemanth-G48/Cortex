import { useEffect, useRef, useState } from 'react';
import { SearchInput } from '../../design/ui';

interface MaterialSearchProps {
  value: string;
  onChange: (q: string) => void;
}

/** Debounced search box for the material library. */
export const MaterialSearch = ({ value, onChange }: MaterialSearchProps) => {
  const [draft, setDraft] = useState(value);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  useEffect(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (draft.trim() !== value) onChange(draft.trim());
    }, 300);
    return () => window.clearTimeout(timer.current);
  }, [draft, onChange, value]);

  return <SearchInput data-page-search aria-label="Search materials" placeholder="Search materials" value={draft} onValueChange={setDraft} />;
};
