import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ContextType } from 'react';
import ProfileContext from '../context/ProfileContext';
import { AppRoutes } from '../app/routes';
import { documentTitle, titleParts } from '../app/routeMeta';
import { Sidebar } from '../components/layout/Sidebar';

const profile = (admin = true) =>
  ({ profile: { id: 1, is_admin: admin }, loading: false, refresh: async () => {} }) as unknown as ContextType<typeof ProfileContext>;

describe('Automation Centre route and nav entry (P9-G)', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('resolves /automation titles from nav.ts (root and every tab)', () => {
    // A tabbed hub root shows its first tab label before the hub label (same as /today: "Today · My Day").
    expect(documentTitle(titleParts('/automation', ''))).toBe('Workflows · Automation Centre · Cortex');
    expect(documentTitle(titleParts('/automation', '?tab=workflows'))).toBe('Workflows · Automation Centre · Cortex');
    expect(documentTitle(titleParts('/automation', '?tab=approvals'))).toBe('Approvals · Automation Centre · Cortex');
    expect(documentTitle(titleParts('/automation', '?tab=runs'))).toBe('Runs · Automation Centre · Cortex');
    expect(documentTitle(titleParts('/automation', '?tab=events'))).toBe('Events · Automation Centre · Cortex');
    expect(documentTitle(titleParts('/automation', '?tab=audit'))).toBe('Audit · Automation Centre · Cortex');
  });

  it('renders the hub at /automation with five tabs and lazy panels (empty data still renders each tab)', async () => {
    render(
      <ProfileContext.Provider value={profile()}>
        <MemoryRouter initialEntries={['/automation']}>
          <AppRoutes />
        </MemoryRouter>
      </ProfileContext.Provider>,
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Automation Centre' }, { timeout: 8000 })).toBeInTheDocument();
    const tabs = await screen.findByRole('tablist', { name: 'Automation Centre sections' }, { timeout: 8000 });
    expect(within(tabs).getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'Workflows',
      'Approvals',
      'Runs',
      'Events',
      'Audit',
    ]);
    expect(within(tabs).getByRole('tab', { selected: true })).toHaveTextContent('Workflows');
    expect(await screen.findByRole('tabpanel')).toBeInTheDocument();
    expect(await screen.findByText('No workflows are registered', {}, { timeout: 8000 })).toBeInTheDocument();

    fireEvent.click(within(tabs).getByRole('tab', { name: 'Runs' }));
    expect(await screen.findByText('No workflow runs yet', {}, { timeout: 8000 })).toBeInTheDocument();
    expect(within(tabs).getByRole('tab', { selected: true })).toHaveTextContent('Runs');
  });

  it('adds Automation Centre to the sidebar next to the unchanged /workflows hub', () => {
    const first = render(
      <ProfileContext.Provider value={profile()}>
        <MemoryRouter initialEntries={['/workflows']}>
          <Sidebar />
        </MemoryRouter>
      </ProfileContext.Provider>,
    );
    const automation = first.getByRole('link', { name: 'Automation' });
    expect(automation).toHaveAttribute('href', '/workflows');
    expect(automation).toHaveAttribute('aria-current', 'page');
    const centre = first.getByRole('link', { name: 'Automation Centre' });
    expect(centre).toHaveAttribute('href', '/automation');
    expect(centre).not.toHaveAttribute('aria-current');
    first.unmount();

    render(
      <ProfileContext.Provider value={profile()}>
        <MemoryRouter initialEntries={['/automation']}>
          <Sidebar />
        </MemoryRouter>
      </ProfileContext.Provider>,
    );
    expect(screen.getByRole('link', { name: 'Automation Centre' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Automation' })).not.toHaveAttribute('aria-current');
  });
});
