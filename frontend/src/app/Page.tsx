import { useState, type ReactNode } from 'react';
import { PageHeader } from '../design/ui';
import { PageActionsContext } from './pageContext';
import './app.css';

export interface PageProps {
  /** The page's single h1. */
  title: string;
  description?: ReactNode;
  breadcrumb?: ReactNode;
  /** Header actions. Header-less tab content uses `usePageActions` instead. */
  actions?: ReactNode;
  /** Tabs / filters shown under the title row. */
  tabs?: ReactNode;
  /**
   * Transitional: the content below still renders its own h1 (an un-migrated page inside a hub).
   * The title then shows as plain context text so the route keeps exactly one heading.
   */
  legacy?: boolean;
  children?: ReactNode;
}

/**
 * Every routed screen renders one Page: title, header actions, optional tabs, then the content.
 * The route-change focus lands on its h1 (`PageHeader` gives it tabIndex -1); the document title
 * comes from nav.ts through `useRouteMeta`.
 */
export function Page({ title, description, breadcrumb, actions, tabs, legacy = false, children }: PageProps) {
  const [slot, setSlot] = useState<ReactNode>(null);
  const shownActions = actions ?? slot;
  return (
    <PageActionsContext.Provider value={setSlot}>
      <div className="app-page">
        {legacy ? (
          <div className="app-page-context">
            <span className="app-page-context-title">{title}</span>
            {tabs}
          </div>
        ) : (
          <PageHeader title={title} description={description} breadcrumb={breadcrumb} actions={shownActions}>
            {tabs}
          </PageHeader>
        )}
        {children}
      </div>
    </PageActionsContext.Provider>
  );
}
