import { useCallback, useEffect, useState } from 'react';
import { X } from '../design/icons';
import { Download } from './layout/navIcons';
import { Button, IconButton } from '../design/ui/Button';
import './install-banner.css';

/**
 * "Add to Home Screen" banner. Listens for the browser's `beforeinstallprompt`, shows a dismissible bar and
 * triggers the native install prompt. Hidden when already running standalone or installed.
 */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const isStandalone = () =>
  (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) ||
  (navigator as unknown as { standalone?: boolean }).standalone === true;

export const InstallBanner = () => {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setDeferred(null);
      setDismissed(true);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const install = useCallback(async () => {
    if (!deferred) return;
    await deferred.prompt();
    await deferred.userChoice;
    setDeferred(null);
    setDismissed(true);
  }, [deferred]);

  if (isStandalone() || dismissed || !deferred) return null;

  return (
    <div className="install-banner" role="region" aria-label="Install the app">
      <Download size={20} aria-hidden="true" className="install-banner-icon" />
      <div className="install-banner-text">
        <strong>Install Cortex</strong>
        <span>Use it offline, right from your home screen.</span>
      </div>
      <Button variant="primary" size="sm" onClick={() => void install()}>Install</Button>
      <IconButton aria-label="Dismiss install prompt" size="sm" onClick={() => setDismissed(true)}><X size={16} aria-hidden="true" /></IconButton>
    </div>
  );
};
