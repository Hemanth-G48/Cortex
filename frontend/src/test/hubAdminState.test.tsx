import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ContextType } from 'react';
import ProfileContext from '../context/ProfileContext';
import { AppRoutes } from '../app/routes';
import { ApiError } from '../data/errors';

// /settings?tab=admin is adminOnly: the hub decides whether to show the panel, "Not available",
// an error with Retry, or loading. These tests pin the three failure modes the route matrix found.
const state = (over: Partial<ContextType<typeof ProfileContext>> = {}) =>
  ({
    profile: null,
    loading: false,
    error: null,
    refresh: vi.fn(async () => {}),
    ...over,
  }) as unknown as ContextType<typeof ProfileContext>;

const at = (url: string, profileState: ContextType<typeof ProfileContext>) =>
  render(
    <ProfileContext.Provider value={profileState}>
      <MemoryRouter initialEntries={[url]}>
        <AppRoutes />
      </MemoryRouter>
    </ProfileContext.Provider>,
  );

describe('Settings › Curriculum admin hub states', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows the shared ErrorState with Retry when the profile API answers 500', async () => {
    const profile = state({ error: new ApiError({ kind: 'http', status: 500, message: 'API 500: boom' }) });
    at('/settings?tab=admin', profile);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't check admin access");
    expect(alert).toHaveTextContent('The server hit an error. Try again in a moment.');
    expect(screen.queryByText('Not available')).toBeNull();

    const retry = screen.getByRole('button', { name: 'Retry' });
    fireEvent.click(retry);
    expect(profile.refresh).toHaveBeenCalledTimes(1);
  });

  it('keeps the "Not available" empty state when the profile API answers 403', async () => {
    at('/settings?tab=admin', state({ error: new ApiError({ kind: 'http', status: 403, message: 'API 403: forbidden' }) }));
    expect(await screen.findByText('Not available')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('keeps the "Not available" empty state when the profile API answers 404', async () => {
    at('/settings?tab=admin', state({ error: new ApiError({ kind: 'http', status: 404, message: 'API 404: not found' }) }));
    expect(await screen.findByText('Not available')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });
});
