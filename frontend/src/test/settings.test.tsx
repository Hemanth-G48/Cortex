import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { Settings } from '../pages/Settings';
import { AIPanel } from '../components/settings/AIPanel';
import { DataPanel } from '../components/settings/DataPanel';
import { ConfirmProvider } from '../design/ui';
import { renderInHub } from './renderInHub';
import { endpoints, profileApi } from '../services/api';

const { user } = vi.hoisted(() => {
  const user = {
    id: 1,
    name: 'Alex',
    avatar: null,
    avatar_class: null,
    current_level: 3,
    current_streak: 5,
    total_xp: 1200,
    created_at: '2026-01-01',
    current_weight: null,
    initial_weight: null,
    target_weight: null,
    membership_status: null,
    next_payment_date: null,
  };
  return { user };
});

vi.mock('../hooks/useProfile', () => ({
  useProfile: vi.fn(() => ({
    profile: user,
    loading: false,
    refresh: vi.fn(),
  })),
}));

vi.mock('../services/api', () => {
  return {
    profileApi: {
      get: vi.fn().mockResolvedValue({ user }),
      getPrefs: vi.fn().mockResolvedValue({ prefs: { ai_model: '' } }),
      updatePrefs: vi.fn().mockResolvedValue({ prefs: { ai_model: '' } }),
    },
    endpoints: {
      kb: {
        documents: { list: vi.fn().mockResolvedValue({ items: [] }) },
        sources: { list: vi.fn().mockResolvedValue({ items: [] }) },
        preferences: {
          get: vi.fn().mockResolvedValue({ depth: 'overview', style: 'concise' }),
          update: vi.fn().mockResolvedValue({ depth: 'overview', style: 'concise' }),
        },
        backup: {
          restore: vi.fn().mockResolvedValue({ restored_files: 0, sources_matched: 0, database_restored: false, database_skipped: false, warnings: [] }),
        },
      },
      ai: {
        health: vi.fn().mockResolvedValue({ available: true, mode: 'openai', model: 'oc/deepseek-v4-flash-free', models: [], providers_count: 0 }),
        models: vi.fn().mockResolvedValue({ models: ['oc/deepseek-v4-flash-free', 'oc/gpt-4o-free'], enabled: true }),
        providers: {
          list: vi.fn().mockResolvedValue({ providers: [], active_id: null }),
          create: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          test: vi.fn(),
          refreshModels: vi.fn(),
          setDefault: vi.fn(),
        },
      },
      google: {
        connect: vi.fn().mockResolvedValue({ url: 'https://accounts.google.com/o/oauth2/auth?...', error: null }),
        status: vi.fn().mockResolvedValue({ connected: false, email: null, scopes: [] }),
        disconnect: vi.fn().mockResolvedValue({ connected: false }),
      },
      classroom: {
        courses: vi.fn().mockResolvedValue({ courses: [], source: 'mock' }),
        assignments: vi.fn().mockResolvedValue({ assignments: [], source: 'mock' }),
      },
      gmail: {
        unread: vi.fn().mockResolvedValue({ count: 0 }),
        messages: vi.fn().mockResolvedValue([]),
      },
      calendarSync: {
        events: vi.fn().mockResolvedValue([]),
      },
      courses: { list: vi.fn().mockResolvedValue([]) },
      assignments: { list: vi.fn().mockResolvedValue([]) },
      exams: { list: vi.fn().mockResolvedValue([]) },
      notes: { list: vi.fn().mockResolvedValue([]) },
      tasks: { list: vi.fn().mockResolvedValue([]) },
      habits: { list: vi.fn().mockResolvedValue([]) },
      goals: { list: vi.fn().mockResolvedValue([]) },
      grades: { list: vi.fn().mockResolvedValue([]), gpa: vi.fn().mockResolvedValue({ gpa: null, courses: [] }) },
      flashcards: { list: vi.fn().mockResolvedValue([]) },
      studyPlans: { list: vi.fn().mockResolvedValue([]) },
      quests: { list: vi.fn().mockResolvedValue([]) },
      projects: { list: vi.fn().mockResolvedValue([]) },
      lifeAreas: { list: vi.fn().mockResolvedValue([]) },
      journal: { list: vi.fn().mockResolvedValue([]) },
      pomodoro: { list: vi.fn().mockResolvedValue([]) },
      schedule: { list: vi.fn().mockResolvedValue([]) },
    },
  };
});

// Each tab is header-less content; the hub supplies Page, the title and the confirm provider.
const inTab = (ui: ReactElement, tab: string) => renderInHub(<ConfirmProvider>{ui}</ConfirmProvider>, { hub: 'settings', tab });
const renderGeneral = () => inTab(<Settings />, 'general');
const renderAI = () => inTab(<AIPanel />, 'ai');
const renderData = () => inTab(<DataPanel />, 'data');

describe('Settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('renders the profile on General and the AI status on the AI tab, under the hub heading', async () => {
    renderGeneral();
    await waitFor(() => expect(screen.getAllByText('Alex').length).toBeGreaterThan(0));
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
  });

  it('shows the AI status on the AI tab', async () => {
    renderAI();
    expect(await screen.findByText(/AI enabled/)).toBeInTheDocument();
  });

  it('lists the Google sync card with connect action when not connected', async () => {
    renderGeneral();
    await waitFor(() => expect(screen.getByText('Google Sync')).toBeInTheDocument());
    expect(screen.getByText('Not connected')).toBeInTheDocument();
    expect(screen.getByText(/Connect Google/)).toBeInTheDocument();
  });

  it('syncing Gmail/Calendar while disconnected shows not-connected, no invented data', async () => {
    renderGeneral();
    await waitFor(() => expect(screen.getByText('Google Sync')).toBeInTheDocument());
    // Disconnected (mock returns empty lists / count 0): syncing must say
    // "not connected" and must not invent messages/events.
    fireEvent.click(screen.getByRole('button', { name: /Sync Gmail/i }));
    await waitFor(() => expect(screen.getByText(/no mail to show/i)).toBeInTheDocument());
    expect(screen.queryByText(/Dr\. Smith|Biology Lab Tomorrow|Prof\. Johnson/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Sync Calendar/i }));
    await waitFor(() => expect(screen.getByText(/no calendar events to show/i)).toBeInTheDocument());
    expect(screen.queryByText(/Biology 101|Study: Chemistry|Math Homework Due/)).not.toBeInTheDocument();
  });

  it('offers a searchable model dropdown from the backend', async () => {
    renderAI();
    await waitFor(() => expect(screen.getByLabelText(/Model override/)).toBeInTheDocument());
    const input = screen.getByLabelText(/Model override/) as HTMLInputElement;

    // Focusing the field opens the dropdown with every model listed.
    fireEvent.focus(input);
    await waitFor(() => expect(screen.getByText(/^oc\/deepseek-v4-flash-free$/)).toBeInTheDocument());
    expect(screen.getByText(/^oc\/gpt-4o-free$/)).toBeInTheDocument();

    // Typing filters the list.
    fireEvent.change(input, { target: { value: 'gpt' } });
    expect(screen.queryByText(/^oc\/deepseek-v4-flash-free$/)).not.toBeInTheDocument();
    expect(screen.getByText(/^oc\/gpt-4o-free$/)).toBeInTheDocument();

    // Selecting an option stages the draft (defect #65 — explicit save).
    fireEvent.mouseDown(screen.getByText(/^oc\/gpt-4o-free$/));
    expect(screen.getByRole('button', { name: /Save model/ })).toBeInTheDocument();
    expect(localStorage.getItem('slos-ai-model')).toBe(null);

    // Clicking Save persists the override locally and on the server.
    fireEvent.click(screen.getByRole('button', { name: /Save model/ }));
    await waitFor(() => expect(localStorage.getItem('slos-ai-model')).toBe('oc/gpt-4o-free'));
    expect(profileApi.updatePrefs).toHaveBeenCalledWith({ ai_model: 'oc/gpt-4o-free' });
  });
});

describe('FN-03 Settings backup restore', () => {
  it('p7_settings_restore_requires_confirm', async () => {
    // Restore now asks through the design-system ConfirmDialog (no window.confirm).
    const nativeConfirm = vi.spyOn(window, 'confirm');
    const { container } = renderData();
    const input = container.querySelector('input[type="file"][accept=".zip,application/zip"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(['zip'], 'vault-backup.zip', { type: 'application/zip' })] } });

    fireEvent.click(await screen.findByRole('button', { name: /Restore backup/ }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('vault-backup.zip');
    fireEvent.click(within(dialog).getByRole('button', { name: /Cancel/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(endpoints.kb.backup.restore).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Restore backup/ }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Restore backup/ }));
    await waitFor(() => expect(endpoints.kb.backup.restore).toHaveBeenCalledTimes(1));
    expect(nativeConfirm).not.toHaveBeenCalled();
    nativeConfirm.mockRestore();
  });
});

describe('Settings load state and export (phase 7, F-C)', () => {
  let downloads: string[];

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    downloads = [];
    URL.createObjectURL = vi.fn(() => 'blob:settings-test');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('p7_settings_models_failed_load_has_retry', async () => {
    vi.mocked(endpoints.ai.models)
      .mockRejectedValueOnce(new Error('models down'))
      .mockResolvedValueOnce({ models: ['oc/gpt-4o-free'], enabled: true } as never);
    renderAI();

    // A failed model list must say so and offer Retry, not silently hide the picker.
    expect(await screen.findByText("Couldn't load AI models")).toBeInTheDocument();
    expect(screen.queryByLabelText(/Model override/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    expect(await screen.findByLabelText(/Model override/)).toBeInTheDocument();
  });

  it('p7_settings_export_reports_dropped_sections', async () => {
    vi.mocked(endpoints.tasks.list).mockRejectedValueOnce(new Error('500'));
    renderData();

    fireEvent.click(screen.getByRole('button', { name: /Export JSON/ }));
    expect((await screen.findByText(/Could not include in the export: tasks/)).closest('.st-result')).toHaveClass('is-fail');
    expect(downloads).toHaveLength(1);
  });

  it('p7_settings_export_filename_is_local_date', async () => {
    // 00:30 on 25 Dec in IST. In UTC this instant is still 24 Dec.
    vi.stubEnv('TZ', 'Asia/Calcutta');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-25T00:30:00+05:30'));
    renderData();

    fireEvent.click(screen.getByRole('button', { name: /Export JSON/ }));
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]).toBe('slos-data-2026-12-25.json');
  });
});

describe('AI providers tab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('empty state offers one Add provider action; the dialog validates before it creates', async () => {
    vi.mocked(endpoints.ai.providers.create).mockResolvedValue({ id: 'p1', name: 'Local', provider_type: 'custom', base_url: 'http://localhost:11434/v1', enabled: true, is_default: false, has_api_key: false, models: [] } as never);
    renderAI();
    expect(await screen.findByText('No providers configured yet')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Add provider' })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Add provider' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save provider' }));
    expect(await within(dialog).findByText('Give this provider a name.')).toBeInTheDocument();
    expect(endpoints.ai.providers.create).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Local' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save provider' }));
    await waitFor(() => expect(endpoints.ai.providers.create).toHaveBeenCalledTimes(1));
    expect(vi.mocked(endpoints.ai.providers.create).mock.calls[0][0]).toMatchObject({ name: 'Local', base_url: 'http://localhost:11434/v1' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('removing a provider asks first and does nothing on cancel', async () => {
    const p = { id: 'p1', name: 'Local', provider_type: 'custom', base_url: 'http://localhost:11434/v1', enabled: true, is_default: true, has_api_key: false, models: [] };
    vi.mocked(endpoints.ai.providers.list).mockResolvedValue({ providers: [p], active_id: 'p1' } as never);
    renderAI();
    fireEvent.click(await screen.findByRole('button', { name: /Remove/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /Cancel/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(endpoints.ai.providers.remove).not.toHaveBeenCalled();
  });
});
