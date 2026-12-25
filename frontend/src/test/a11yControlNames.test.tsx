import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QuestCenter } from '../components/rpg/QuestCenter';
import { MissionCenter } from '../components/rpg/MissionCenter';
import { RewardCenter } from '../components/rpg/RewardCenter';

// F-11: form controls on the quest-centre widgets must have accessible names.
// The network is stubbed: the components only need empty lists to render their toolbars.
describe('quest-centre control accessible names', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => [],
    })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('QuestCenter toolbar controls are named', () => {
    render(<MemoryRouter><QuestCenter /></MemoryRouter>);
    expect(screen.getByRole('textbox', { name: 'Search quests' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Filter quests by category' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Filter quests by priority' })).toBeInTheDocument();
  });

  it('MissionCenter toolbar controls are named', () => {
    render(<MemoryRouter><MissionCenter /></MemoryRouter>);
    expect(screen.getByRole('textbox', { name: 'Search missions' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Filter missions by priority' })).toBeInTheDocument();
  });

  it('RewardCenter toolbar controls are named', () => {
    render(<MemoryRouter><RewardCenter /></MemoryRouter>);
    expect(screen.getByRole('combobox', { name: 'Sort rewards' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Filter rewards by category' })).toBeInTheDocument();
  });
});
