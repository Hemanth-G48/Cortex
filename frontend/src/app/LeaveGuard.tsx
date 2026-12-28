import { useEffect, useState } from 'react';
import { useInRouterContext, useLocation, useNavigate } from 'react-router-dom';
import { ConfirmDialog } from '../design/ui/Dialog';

const tabOf = (search: string) => new URLSearchParams(search).get('tab');

/**
 * Render while a form holds unsaved edits (`when`). The browser warns on reload or tab close, and a click on an
 * in-app link that leaves the page or switches hub tab asks through a ConfirmDialog (in-page `?note=` changes pass).
 * shortcut: no data router (it adds ~54 KB to the initial bundle), so the Back button and programmatic
 * navigation (command palette) are not intercepted; upgrade only if the owner accepts that bundle cost.
 */
export function LeaveGuard({ when }: { when: boolean }) {
  // Settings forms are also rendered without a router (tests); there only the reload warning applies.
  const inRouter = useInRouterContext();
  return inRouter ? <RouterGuard when={when} /> : <ReloadGuard when={when} />;
}

function ReloadGuard({ when }: { when: boolean }) {
  useEffect(() => {
    if (!when) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [when]);
  return null;
}

function RouterGuard({ when }: { when: boolean }) {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const [target, setTarget] = useState<string | null>(null);

  useEffect(() => {
    if (!when) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === pathname && tabOf(url.search) === tabOf(search)) return;
      e.preventDefault();
      e.stopPropagation();
      setTarget(url.pathname + url.search + url.hash);
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', onClick, true);
    };
  }, [when, pathname, search]);

  return (
    <ConfirmDialog
      open={when && target !== null}
      title="Discard unsaved changes?"
      message="You have edits that are not saved. Leaving now loses them."
      confirmLabel="Discard and leave"
      cancelLabel="Keep editing"
      tone="danger"
      onConfirm={() => { const to = target; setTarget(null); if (to) navigate(to); }}
      onCancel={() => setTarget(null)}
    />
  );
}
