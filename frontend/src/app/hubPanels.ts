import { lazy, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react';

export type Loader = () => Promise<{ default: ComponentType }>;

export interface PanelDef {
  /** Tab id from nav.ts (`main` for a hub without tabs). */
  id: string;
  load: Loader;
  /** `?view=` variants of the tab, by view id. */
  views?: Record<string, Loader>;
  /**
   * True until the tab content is migrated to header-less content under `Page`:
   * the old page still renders its own h1 and header (C1 stubs; the owning package clears it).
   */
  legacy?: boolean;
  /** Wrap the lazy panel, e.g. a tab-local ErrorBoundary. */
  wrap?: (panel: ReactNode) => ReactNode;
}

export interface Panel extends PanelDef {
  Component: LazyExoticComponent<ComponentType>;
  ViewComponents: Record<string, LazyExoticComponent<ComponentType>>;
}

/**
 * Create the lazy components once, at module scope (a lazy created inside a component body
 * breaks Suspense). Hub files call this and pass the result to `<Hub>`.
 */
export function definePanels(defs: PanelDef[]): Panel[] {
  return defs.map((d) => ({
    legacy: true,
    ...d,
    Component: lazy(d.load),
    ViewComponents: Object.fromEntries(Object.entries(d.views ?? {}).map(([k, l]) => [k, lazy(l)])),
  }));
}

/** Adapter for `lazy`/`load`: named export -> default. */
export const named = <K extends string>(loader: () => Promise<Record<K, ComponentType>>, name: K): Loader =>
  () => loader().then((m) => ({ default: m[name] }));

