import { createContext, useState, useEffect, useCallback, type ReactNode } from 'react';
import { profileApi, type User } from '../services/api';
import { toApiError, type ApiError } from '../data/errors';

interface ProfileState {
  profile: User | null;
  loading: boolean;
  /** Why the last profile load failed, or null when it succeeded / is still loading. */
  error: ApiError | null;
  refresh: () => Promise<void>;
}

const ProfileContext = createContext<ProfileState>({
  profile: null,
  loading: true,
  error: null,
  refresh: async () => {},
});

/**
 * Single-owner profile provider.
 *
 * The application is a local, single-user app: there is exactly one owner and
 * no login. This provider loads the owner's profile once and exposes it to
 * the whole tree, replacing the old multi-user AuthContext.
 */
export const ProfileProvider = ({ children }: { children: ReactNode }) => {
  const [profile, setProfile] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const r = await profileApi.get();
      setProfile(r.user);
      setError(null);
    } catch (e) {
      // Keep the failure type/status: an admin-only tab shows an error + Retry on 5xx,
      // but stays "Not available" when the server says the owner does not exist (403/404).
      setProfile(null);
      setError(toApiError(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <ProfileContext.Provider value={{ profile, loading, error, refresh }}>
      {children}
    </ProfileContext.Provider>
  );
};

export default ProfileContext;
