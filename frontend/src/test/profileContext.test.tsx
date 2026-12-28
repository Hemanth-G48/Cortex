import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ProfileProvider } from '../context/ProfileContext';
import { useProfile } from '../hooks/useProfile';
import { profileApi } from '../services/api';
import { ApiError } from '../data/errors';

vi.mock('../services/api', () => ({ profileApi: { get: vi.fn() } }));

const Probe = () => {
  const { profile, loading, error } = useProfile();
  return (
    <output data-testid="probe">
      {loading ? 'loading' : `${error ? `error:${error.status}` : 'ok'}:${profile?.is_admin ? 'admin' : 'user'}`}
    </output>
  );
};

describe('ProfileProvider failure status', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('exposes the profile on success', async () => {
    vi.mocked(profileApi.get).mockResolvedValueOnce({ user: { id: 1, is_admin: true } } as never);
    render(<ProfileProvider><Probe /></ProfileProvider>);
    expect(await screen.findByText('ok:admin')).toBeInTheDocument();
  });

  it('records a 500 as an error with status 500', async () => {
    vi.mocked(profileApi.get).mockRejectedValueOnce(new ApiError({ kind: 'http', status: 500, message: 'API 500: boom' }));
    render(<ProfileProvider><Probe /></ProfileProvider>);
    expect(await screen.findByText('error:500:user')).toBeInTheDocument();
  });

  it('records a 404 as an error with status 404 (the hub treats it as not available)', async () => {
    vi.mocked(profileApi.get).mockRejectedValueOnce(new ApiError({ kind: 'http', status: 404, message: 'API 404: not found' }));
    render(<ProfileProvider><Probe /></ProfileProvider>);
    expect(await screen.findByText('error:404:user')).toBeInTheDocument();
  });
});
