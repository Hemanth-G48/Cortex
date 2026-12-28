import { useContext, useEffect } from 'react';
import { UNSAFE_DataRouterContext, useBlocker } from 'react-router-dom';
import { ConfirmDialog } from '../design/ui';

/** Blocks a navigation that leaves the page or switches hub tab (not in-page `?note=`-style changes). */
function Blocking() {
  const blocker = useBlocker(({ currentLocation: a, nextLocation: b }) =>
    a.pathname !== b.pathname || new URLSearchParams(a.search).get('tab') !== new URLSearchParams(b.search).get('tab'));
  return (
    <ConfirmDialog
      open={blocker.state === 'blocked'}
      title="Discard unsaved changes?"
      message="You have edits that are not saved. Leaving now loses them."
      confirmLabel="Discard and leave"
      cancelLabel="Keep editing"
      tone="danger"
      onConfirm={() => blocker.proceed?.()}
      onCancel={() => blocker.reset?.()}
    />
  );
}

/**
 * Render while a form holds unsaved edits (`when`): the browser warns on reload or tab close, and in-app
 * navigation (sidebar, palette, hub tab, Back) asks through a ConfirmDialog. The in-app block needs the data
 * router mounted by `app/App.tsx`; under a plain MemoryRouter (tests, stories) only the reload warning applies.
 */
export function LeaveGuard({ when }: { when: boolean }) {
  const dataRouter = useContext(UNSAFE_DataRouterContext);
  useEffect(() => {
    if (!when) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [when]);
  return dataRouter && when ? <Blocking /> : null;
}
