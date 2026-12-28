import type { ComponentProps } from 'react';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmProvider } from '../design/ui';
import { ToastProvider } from '../components/shared/Toast';
import { Tutor } from '../pages/Tutor';

/**
 * Render the Tutor panel the way the hub does: router (route state carries the note scope), the confirm
 * dialog and the toast region. `toasts: false` leaves the toast region out so a test that looks for the
 * scope banner by `role=status` sees only that one status region.
 */
export const renderTutor = (entries: ComponentProps<typeof MemoryRouter>['initialEntries'] = ['/tutor'], { toasts = true } = {}) => {
  const body = (
    <MemoryRouter initialEntries={entries}>
      <ConfirmProvider>
        <Tutor />
      </ConfirmProvider>
    </MemoryRouter>
  );
  return render(toasts ? <ToastProvider>{body}</ToastProvider> : body);
};
