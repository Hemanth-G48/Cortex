import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { endpoints } from '../services/api';
import { CommandPalette } from '../components/layout/CommandPalette';

vi.mock('../services/api', () => {
  const groups = {
    vault: [{ id: 1, title: 'hello.md', domain: 'vault', snippet: 'the quick fox', url: '/knowledge-base', score: 0.9 }],
    tasks: [{ id: 5, title: 'Finish essay', domain: 'tasks', snippet: 'task', url: '/dashboard', score: 1 }],
    materials: [{ id: 9, title: 'lecture notes', domain: 'materials', snippet: 'desc', url: '/curriculum', score: 1 }],
  };
  return {
    endpoints: {
      login: vi.fn().mockResolvedValue({ user: null }),
      search: {
        global: vi.fn().mockResolvedValue({
          items: Object.values(groups).flat(),
          groups,
          total: 3,
          query: 'quick',
          domains: ['vault', 'tasks', 'materials'],
        }),
      },
    },
  };
});

const openWithShortcut = () => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, shiftKey: true }));
};

describe('CommandPalette', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('opens on Ctrl+Shift+K and shows the idle prompt', async () => {
    render(
      <MemoryRouter>
        <CommandPalette />
      </MemoryRouter>,
    );
    openWithShortcut();
    await waitFor(() => expect(screen.getByLabelText('Global search query')).toBeInTheDocument());
    expect(screen.getByText(/Type to search your vault/)).toBeInTheDocument();
  });

  it('runs the global search and groups results by domain', async () => {
    render(
      <MemoryRouter>
        <CommandPalette />
      </MemoryRouter>,
    );
    openWithShortcut();
    const input = await screen.findByLabelText('Global search query');
    fireEvent.change(input, { target: { value: 'quick' } });

    await waitFor(() => expect(screen.getByText('hello.md')).toBeInTheDocument());
    expect(screen.getByText('Finish essay')).toBeInTheDocument();
    expect(screen.getByText('lecture notes')).toBeInTheDocument();
    // Group headers render the capitalized label (CSS uppercases the display).
    for (const label of ['Vault', 'Tasks', 'Materials']) expect(screen.getByText(label, { selector: '.palette-group' })).toBeInTheDocument();
  });

  it('closes on Escape', async () => {
    render(
      <MemoryRouter>
        <CommandPalette />
      </MemoryRouter>,
    );
    openWithShortcut();
    const input = await screen.findByLabelText('Global search query');
    fireEvent.keyDown(input, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByLabelText('Global search query')).not.toBeInTheDocument());
  });

  const Where = () => <div data-testid="where">{useLocation().pathname}{useLocation().search}</div>;
  const mountWithRoute = () => render(<MemoryRouter><CommandPalette /><Where /></MemoryRouter>);

  it('opens on Ctrl+K and on the shell event, Ctrl+K again closes it', async () => {
    mountWithRoute();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
    await screen.findByRole('dialog', { name: 'Global search' });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('arrow keys move the selection and Enter runs the command', async () => {
    mountWithRoute();
    openWithShortcut();
    const input = await screen.findByLabelText('Global search query');
    fireEvent.change(input, { target: { value: 'tasks' } });
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/tasks'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a search hit opens the real route, not the url the backend sent', async () => {
    mountWithRoute();
    openWithShortcut();
    fireEvent.change(await screen.findByLabelText('Global search query'), { target: { value: 'quick' } });
    fireEvent.click(await screen.findByText('Finish essay'));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/tasks'));
  });

  it('shows an error with Retry instead of an empty list when search fails', async () => {
    vi.mocked(endpoints.search.global).mockRejectedValueOnce(new Error('down'));
    mountWithRoute();
    openWithShortcut();
    fireEvent.change(await screen.findByLabelText('Global search query'), { target: { value: 'quick' } });
    const retry = await screen.findByRole('button', { name: 'Retry' });
    fireEvent.click(retry);
    expect(await screen.findByText('hello.md')).toBeInTheDocument();
  });

  it('does not open over another dialog', async () => {
    const other = document.createElement('div');
    other.setAttribute('aria-modal', 'true');
    document.body.append(other);
    mountWithRoute();
    openWithShortcut();
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByLabelText('Global search query')).toBeNull();
    other.remove();
  });
});
