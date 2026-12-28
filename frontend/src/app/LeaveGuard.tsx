import { useEffect, useState } from 'react';
import { useInRouterContext, useLocation, useNavigate } from 'react-router-dom';
import { ConfirmDialog } from '../design/ui/Dialog';

const tabOf = (search: string) => new URLSearchParams(search).get('tab');
// Hub tab strip only: the direct tablist of Hub's Tabs (inner tabs live deeper in the panel).
const HUB_TAB = '.app-hub-tabs > [role="tablist"] > [role="tab"]';
const tabIdOf = (el: Element) => {
  const i = el.id.lastIndexOf('-tab-');
  return i < 0 ? '' : el.id.slice(i + 5);
};

/**
 * Render while a form holds unsaved edits (`when`). The browser warns on reload or tab close, and a click on an
 * in-app link that leaves the page or switches hub tab (or an arrow key on the hub tab strip) asks through a
 * ConfirmDialog (in-page `?note=` changes pass).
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
    // The URL to confirm, or null when the navigation is external or stays on the same page and tab.
    const ask = (href: string) => {
      const url = new URL(href, window.location.href);
      if (url.origin !== window.location.origin) return null;
      if (url.pathname === pathname && tabOf(url.search) === tabOf(search)) return null;
      return url.pathname + url.search + url.hash;
    };
    const hubTabHref = (tab: Element) => `${window.location.origin}${pathname}?tab=${encodeURIComponent(tabIdOf(tab))}`;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const el = e.target as Element | null;
      const a = el?.closest?.('a[href]') as HTMLAnchorElement | null;
      const tab = el?.closest?.(HUB_TAB) as HTMLButtonElement | null;
      let to: string | null = null;
      if (tab) to = ask(hubTabHref(tab));
      else if (a && !(a.target && a.target !== '_self') && !a.hasAttribute('download')) to = ask(a.href);
      if (!to) return;
      e.preventDefault();
      e.stopPropagation();
      setTarget(to);
    };
    // The tab strip selects on arrow keys; guard that route too (Enter/Space fire a click, handled above).
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!/^(ArrowRight|ArrowLeft|Home|End)$/.test(e.key)) return;
      const el = document.activeElement;
      const tab = el?.closest?.(HUB_TAB) as HTMLButtonElement | null;
      if (!tab) return;
      const tabs = Array.from(tab.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([disabled])') ?? []);
      const i = tabs.indexOf(tab);
      if (i < 0 || tabs.length === 0) return;
      const next = tabs[e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i - 1 + tabs.length) % tabs.length : e.key === 'Home' ? 0 : tabs.length - 1];
      if (!next || next === tab) return;
      const to = ask(hubTabHref(next));
      if (!to) return;
      e.preventDefault();
      e.stopPropagation();
      setTarget(to);
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKeyDown, true);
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
