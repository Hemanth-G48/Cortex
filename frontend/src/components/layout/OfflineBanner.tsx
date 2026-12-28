import { useOnline } from '../../hooks/useOnline';
import { WifiOff } from './navIcons';

/**
 * Shown while the browser reports no connection (FRONTEND_ARCHITECTURE 6.4). Reads come from the service worker
 * cache where it has them; writes are not queued, so the text says plainly that changes will not save.
 */
export function OfflineBanner() {
  const online = useOnline();
  if (online) return null;
  return (
    <div className="shell-offline" role="status" data-testid="offline-banner">
      <WifiOff size={16} aria-hidden="true" />
      <span><strong>You're offline.</strong> You can read data that was already loaded; changes can't be saved until the connection is back.</span>
    </div>
  );
}
