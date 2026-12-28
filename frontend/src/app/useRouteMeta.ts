import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { documentTitle, titleParts, PRODUCT } from './routeMeta';

/** A detail page that knows its record name overrides the generic title (`useDocumentTitle`). */
let override: { path: string; title: string } | null = null;

/**
 * Set the document title once a record has loaded (`Algorithms · Course · Cortex`).
 * Pass undefined while loading: the generic route title stays instead of `Loading…`.
 */
export function useDocumentTitle(name: string | undefined | null): void {
  const { pathname } = useLocation();
  useEffect(() => {
    if (!name) return;
    override = { path: pathname, title: `${name} · ${PRODUCT}` };
    document.title = override.title;
    return () => {
      if (override?.path === pathname) override = null;
    };
  }, [name, pathname]);
}

const MAIN_ID = 'main-content';

/**
 * Per route change (FRONTEND_ARCHITECTURE 3.6): set the title, scroll main to the top, move
 * focus to the page h1 (main as fallback) and return a sentence for a polite live region.
 * A `?tab=`/`?q=` change only updates the title: focus stays on the tab. The first load
 * never steals focus.
 */
export function useRouteMeta(): string {
  const { pathname, search } = useLocation();
  const [announcement, setAnnouncement] = useState('');
  const firstPath = useRef<string | null>(null);

  // Title: pathname + tab.
  useEffect(() => {
    const parts = titleParts(pathname, search);
    const title = override?.path === pathname ? override.title : documentTitle(parts);
    document.title = title;
  }, [pathname, search]);

  // Focus + announcement: pathname only.
  useEffect(() => {
    // The first run, and StrictMode's dev-only second run on mount (same path), are not navigations (CR-C2-6).
    if (firstPath.current === null || firstPath.current === pathname) {
      firstPath.current = pathname;
      return;
    }
    firstPath.current = pathname;
    const main = document.getElementById(MAIN_ID);
    if (!main) return;
    const wasInPage = () => {
      const a = document.activeElement;
      if (!a || a === document.body || main.contains(a)) return true;
      // Persistent chrome (the sidebar link that was just used, the top bar) is not an overlay:
      // a route change still moves focus to the new h1. Only a focus owner inside an open
      // dialog/alertdialog/popover (one that took focus) wins.
      return !(a instanceof Element && a.closest('[role="dialog"],[role="alertdialog"],[data-dialog-backdrop]'));
    };
    const parts = titleParts(pathname, window.location.search);
    setAnnouncement(`Navigated to ${parts[0] ?? PRODUCT}`);
    window.scrollTo?.({ top: 0 }); // the window scrolls (`.main-content` has no overflow of its own)

    let done = false;
    const focusNow = (): boolean => {
      if (done) return true;
      if (!wasInPage()) { done = true; return true; } // a dialog or the palette already took focus: it wins
      const h1 = main.querySelector<HTMLElement>('h1');
      if (!h1) return false;
      if (!h1.hasAttribute('tabindex')) h1.setAttribute('tabindex', '-1');
      h1.focus({ preventScroll: true });
      done = true;
      return true;
    };
    if (focusNow()) return;
    // The route chunk is still loading: wait for its h1, then fall back to main.
    const observer = new MutationObserver(() => { if (focusNow()) observer.disconnect(); });
    observer.observe(main, { childList: true, subtree: true });
    const fallback = window.setTimeout(() => {
      observer.disconnect();
      if (!done && wasInPage()) main.focus({ preventScroll: true });
    }, 2000);
    return () => { observer.disconnect(); window.clearTimeout(fallback); };
  }, [pathname]);

  return announcement;
}
