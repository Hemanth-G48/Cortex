import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { Practice } from '../pages/Practice';

vi.mock('../services/api', () => ({
  profileApi: { get: vi.fn().mockResolvedValue({ id: 1, name: 'Alex' }) },
  endpoints: {
    subjects: {
      list: vi.fn().mockResolvedValue({
        items: [{ id: 3, status: 'confirmed', parsed: { title: 'Biology' } }],
      }),
      topics: {
        list: vi.fn().mockResolvedValue({
          items: [{ id: 7, name: 'Cells', status: 'confirmed' }],
        }),
      },
    },
    kb: {
      stats: vi.fn().mockResolvedValue({ document_count: 0, total_documents: 0 }),
      practice: {
        questions: vi.fn().mockResolvedValue({ items: [] }),
        generate: vi.fn(),
      },
    },
  },
}));

const renderPractice = () =>
  render(
    <MemoryRouter>
      <Practice />
    </MemoryRouter>,
  );

describe('W8 accessibility: Practice tabs', () => {
  it('p7_tabs_have_role_tab_and_aria_selected', async () => {
    renderPractice();
    const tablist = await screen.findByRole('tablist');
    const tabs = screen.getAllByRole('tab');
    expect(tablist).toContainElement(tabs[0]);
    expect(tabs).toHaveLength(4);

    const selected = tabs.filter((t) => t.getAttribute('aria-selected') === 'true');
    expect(selected).toHaveLength(1);
    expect(selected[0]).toHaveTextContent('Question Bank');
  });

  it('p7_tabs_arrow_keys_move_focus', async () => {
    renderPractice();
    const tablist = await screen.findByRole('tablist');
    const [bank, adaptive] = screen.getAllByRole('tab');

    bank.focus();
    fireEvent.keyDown(tablist, { key: 'ArrowRight' });
    expect(adaptive).toHaveFocus();
    expect(adaptive).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(tablist, { key: 'ArrowLeft' });
    expect(bank).toHaveFocus();
    expect(bank).toHaveAttribute('aria-selected', 'true');
  });
});
