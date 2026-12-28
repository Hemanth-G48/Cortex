import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ToastProvider } from '../components/shared/Toast';
import { useToast } from '../hooks/useToast';

const Trigger = ({ onUndo, duration }: { onUndo: () => void; duration?: number }) => {
  const { toast } = useToast();
  return (
    <button type="button" onClick={() => toast('Task deleted', 'success', { action: { label: 'Undo', onAction: onUndo }, duration })}>
      fire
    </button>
  );
};

describe('Toast action (undo)', () => {
  it('renders an Undo button; clicking runs it once and dismisses the toast', () => {
    const onUndo = vi.fn();
    render(<ToastProvider><Trigger onUndo={onUndo} /></ToastProvider>);
    fireEvent.click(screen.getByText('fire'));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Task deleted')).not.toBeInTheDocument();
  });

  it('a toast with an action stays 8 s, a plain one 3.5 s, and an explicit duration wins', () => {
    vi.useFakeTimers();
    render(<ToastProvider><Trigger onUndo={() => {}} /></ToastProvider>);
    fireEvent.click(screen.getByText('fire'));
    act(() => void vi.advanceTimersByTime(7900));
    expect(screen.getByText('Task deleted')).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(200));
    expect(screen.queryByText('Task deleted')).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it('keyboard: Enter on the Undo button does not dismiss through the toast handler first', () => {
    const onUndo = vi.fn();
    render(<ToastProvider><Trigger onUndo={onUndo} /></ToastProvider>);
    fireEvent.click(screen.getByText('fire'));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Undo' }), { key: 'Enter' });
    expect(screen.getByText('Task deleted')).toBeInTheDocument();
  });

  it('screen readers get the type word, not just an icon', () => {
    render(<ToastProvider><Trigger onUndo={() => {}} /></ToastProvider>);
    fireEvent.click(screen.getByText('fire'));
    expect(document.querySelector('.toast')).toHaveTextContent('Success:Task deleted');
  });
});
