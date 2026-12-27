import type { KeyboardEvent } from 'react';
import { Check } from '../../design/icons';
import { cx } from '../../design/ui';

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
export const letterOf = (i: number) => LETTERS[i] ?? String(i + 1);

export interface ChoiceListProps {
  options: string[];
  /** Index of the chosen option, or null. */
  selected: number | null;
  onSelect: (index: number) => void;
  /** Accessible name of the group. */
  label: string;
  /** Radio semantics with arrow-key movement (the quiz runner); otherwise a group of toggle buttons. */
  radio?: boolean;
  disabled?: boolean;
}

/** Answer choices. The chosen one shows a check mark and a border, never colour alone. */
export const ChoiceList = ({ options, selected, onSelect, label, radio = false, disabled }: ChoiceListProps) => {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!radio) return;
    // Arrow keys move the selection (a11y Phase 93); Enter/Space are handled natively.
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      onSelect(Math.min(options.length - 1, (selected ?? -1) + 1));
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onSelect(Math.max(0, (selected ?? options.length) - 1));
    }
  };
  return (
    <div role={radio ? 'radiogroup' : 'group'} aria-label={label} className="pr-choices" onKeyDown={onKeyDown}>
      {options.map((o, i) => {
        const on = selected === i;
        return (
          <button
            key={i}
            type="button"
            role={radio ? 'radio' : undefined}
            aria-checked={radio ? on : undefined}
            aria-pressed={radio ? undefined : on}
            aria-label={radio ? `Option ${letterOf(i)}: ${o}` : undefined}
            disabled={disabled}
            className={cx('pr-choice', on && 'is-selected')}
            onClick={() => onSelect(i)}
          >
            <span className="pr-choice-text"><span className="pr-choice-letter">{letterOf(i)}.</span>{' '}<span>{o}</span></span>
            {on && <Check size={16} aria-hidden="true" className="pr-choice-check" />}
          </button>
        );
      })}
    </div>
  );
};
