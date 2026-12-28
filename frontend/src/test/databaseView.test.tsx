import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DatabaseViewTable } from '../components/vault/DatabaseViewTable';
import type { DatabaseRow } from '../services/api';

const rows: DatabaseRow[] = [
  { table: 'tasks', id: 3, label: 'Write report', status: 'Completed', count: 12 },
  { table: 'habits', id: 1, label: 'Morning run', status: 'Active', count: 40 },
  { table: 'tasks', id: 2, label: 'Revise notes', status: 'Pending', count: 5 },
];

const rowTexts = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((r) => r.textContent ?? '');

describe('DatabaseViewTable', () => {
  it('sorts rows by the Count column', () => {
    render(<DatabaseViewTable rows={rows} />);
    // The shared Table sorts ascending first, then descending.
    fireEvent.click(screen.getByRole('button', { name: /Count/i }));
    expect(rowTexts()[0]).toContain('Revise notes');
    fireEvent.click(screen.getByRole('button', { name: /Count/i }));
    expect(rowTexts()[0]).toContain('Morning run');
  });

  it('filters rows by text', () => {
    render(<DatabaseViewTable rows={rows} />);
    fireEvent.change(screen.getByPlaceholderText(/Filter rows/i), {
      target: { value: 'morning' },
    });
    expect(screen.queryByText('Write report')).not.toBeInTheDocument();
    expect(screen.getByText('Morning run')).toBeInTheDocument();
  });
});
