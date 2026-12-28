import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { on } from '../../data/events';
import { useOnline } from '../../hooks/useOnline';
import { useProfile } from '../../hooks/useProfile';

const PaletteBody = lazy(() => import('./PaletteBody'));

/**
 * Command palette: jump to any hub or tab, run a command, or search the vault / curriculum / tasks.
 * Opens on Mod+K, Ctrl+Shift+K and the `shell:palette` event; self-listening so it works mounted anywhere.
 * The dialog itself (PaletteBody) is a lazy chunk: only this small listener is in the first load.
 */
export const CommandPalette = () => {
  const navigate = useNavigate();
  const online = useOnline();
  const { profile } = useProfile();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'k' || !(e.ctrlKey || e.metaKey)) return;
      if (e.altKey) return;
      // Dispatched on `window` by some callers, so the target is not always an element.
      if (e.target instanceof Element && e.target.closest('[data-shortcuts="off"]')) return;
      // Another dialog owns the keyboard (the palette itself counts as owning it, so it toggles).
      const modal = document.querySelector('[aria-modal="true"]:not(.palette)');
      if (modal) return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    window.addEventListener('keydown', onKey);
    const off = on('shell:palette', () => setOpen(true));
    return () => {
      window.removeEventListener('keydown', onKey);
      off();
    };
  }, []);

  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <PaletteBody onClose={close} navigate={navigate} online={online} isAdmin={!!profile?.is_admin} />
    </Suspense>
  );
};
