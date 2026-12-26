import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ToastProvider } from '../components/shared/Toast';
import { useToast } from '../hooks/useToast';

const Trigger = ({ message }: { message: string }) => {
  const { toast } = useToast();
  return <button type="button" onClick={() => toast(message, 'error')}>fire</button>;
};

const setup = (message: string) => {
  render(
    <ToastProvider>
      <Trigger message={message} />
    </ToastProvider>,
  );
  fireEvent.click(screen.getByText('fire'));
  return screen.getByText(message).closest('.toast') as HTMLElement;
};

describe('Toast', () => {
  it('p7_toast_container_is_live_region', () => {
    setup('Save failed');
    const container = document.querySelector('.toast-container') as HTMLElement;
    expect(container).toHaveAttribute('role', 'status');
    expect(container).toHaveAttribute('aria-live', 'polite');
  });

  it('p7_toast_dismiss_by_keyboard', () => {
    const toastEl = setup('Save failed');
    expect(toastEl).toHaveAttribute('tabindex', '0');
    fireEvent.keyDown(toastEl, { key: 'Enter' });
    expect(screen.queryByText('Save failed')).not.toBeInTheDocument();
  });
});
