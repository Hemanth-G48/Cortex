import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Skills } from '../pages/Skills';
import { ApiError } from '../data/errors';
import { endpoints } from '../services/api';
import { expectModalContract } from './modalContract';

vi.mock('../services/api', () => ({
  endpoints: {
    kb: { skills: { profile: vi.fn(), map: vi.fn(), export: vi.fn() } },
    subjects: { list: vi.fn() },
  },
}));

vi.mock('../components/NotificationsBell', () => ({
  NotificationsBell: () => null,
}));

const renderPage = () => render(<MemoryRouter><Skills /></MemoryRouter>);

describe('Skills page load state (W3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(endpoints.kb.skills.profile).mockReset();
    vi.mocked(endpoints.subjects.list).mockResolvedValue({ items: [] } as never);
  });

  it('p7_skills_failed_load_not_empty', async () => {
    vi.mocked(endpoints.kb.skills.profile).mockRejectedValue(new ApiError({ kind: 'http', status: 400, detail: 'Skills service down', message: 'API 400: Skills service down' }));

    renderPage();

    // The error is the only message: a failed load is not "No skills mapped yet".
    expect(await screen.findByText('Skills service down')).toBeInTheDocument();
    expect(screen.queryByText('No skills mapped yet')).not.toBeInTheDocument();
  });
});

describe('DS-1 Skills export dialog uses the shared Modal', () => {
  it('p7_skills_export_modal_contract', async () => {
    vi.mocked(endpoints.kb.skills.profile).mockResolvedValue({ skills: [] } as never);
    vi.mocked(endpoints.subjects.list).mockResolvedValue({ items: [] } as never);
    vi.mocked(endpoints.kb.skills.export).mockResolvedValue({ content: '# Skill portfolio' } as never);

    renderPage();

    await expectModalContract(await screen.findByRole('button', { name: 'Export Markdown' }), 'Skill portfolio (markdown)');
  });
});

describe('Skills export dialog focus return', () => {
  it('p7_skills_export_returns_focus_to_trigger_after_slow_load', async () => {
    vi.mocked(endpoints.kb.skills.profile).mockResolvedValue({ skills: [] } as never);
    vi.mocked(endpoints.subjects.list).mockResolvedValue({ items: [] } as never);
    let resolveExport!: (v: unknown) => void;
    vi.mocked(endpoints.kb.skills.export).mockReturnValue(new Promise((r) => { resolveExport = r; }) as never);

    renderPage();

    const trigger = await screen.findByRole('button', { name: 'Export JSON' });
    trigger.focus();
    fireEvent.click(trigger);
    await act(async () => resolveExport({ content: '{}' }));
    await screen.findByRole('dialog', { name: 'Skill portfolio (json)' });
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });
});
