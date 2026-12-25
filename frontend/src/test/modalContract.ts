import { expect } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';

/** DS-1 contract: opens as a dialog named by its title, Escape closes it, focus returns to the trigger. */
export const expectModalContract = async (trigger: HTMLElement, title: string) => {
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: title });
  expect(dialog).toHaveAttribute('aria-modal', 'true');
  fireEvent.keyDown(document, { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(trigger).toHaveFocus();
};
