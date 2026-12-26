import type { KeyboardEvent } from 'react';

/**
 * Keydown handler that runs `action` on Enter or Space, for a clickable
 * element with role="button". Ignores keys from nested controls so that a
 * button inside the card does not also trigger the card.
 */
export const activateOnKey = (action: () => void) => (e: KeyboardEvent<HTMLElement>) => {
  if (e.target !== e.currentTarget) return;
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  action();
};
