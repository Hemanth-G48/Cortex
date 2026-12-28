import type { ReactElement } from 'react';
import { ConfirmProvider } from '../design/ui';
import { ToastProvider } from '../components/shared/Toast';
import { renderInHub } from './renderInHub';

/** Render a Second Brain tab the way the hub does (Page header, router, profile) with the toast region and confirm dialog available. */
export const renderSb = (ui: ReactElement, tab: 'library' | 'notes' | 'search' | 'graph' | 'writer' | 'reading', query?: string) =>
  renderInHub(<ToastProvider><ConfirmProvider>{ui}</ConfirmProvider></ToastProvider>, { hub: 'second-brain', tab, query });
