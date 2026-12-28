import { afterEach, describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { useEffect } from 'react';
import { useDocumentTitle, useRouteMeta } from '../app/useRouteMeta';
import { documentTitle, titleParts } from '../app/routeMeta';

let go: (to: string) => void = () => {};

function Shell({ detailName }: { detailName?: string }) {
  const announcement = useRouteMeta();
  const nav = useNavigate();
  useEffect(() => { go = nav; });
  return (
    <>
      <button type="button">outside</button>
      <main id="main-content" tabIndex={-1}>
        <Routes>
          <Route path="/" element={<h1>Overview page</h1>} />
          <Route path="/habits" element={<><h1>Habits page</h1><button type="button">tab</button></>} />
          <Route path="/courses/:id" element={<Detail name={detailName} />} />
          <Route path="/bare" element={<p>no heading</p>} />
        </Routes>
      </main>
      <div role="status" data-testid="live">{announcement}</div>
    </>
  );
}
const Detail = ({ name }: { name?: string }) => { useDocumentTitle(name); return <h1>Course</h1>; };

const mount = (url: string, detailName?: string) =>
  render(<MemoryRouter initialEntries={[url]}><Shell detailName={detailName} /></MemoryRouter>);

describe('useRouteMeta', () => {
  afterEach(() => { document.title = ''; });

  it('titles come from nav.ts: hub, tab, detail and unknown', () => {
    expect(documentTitle(titleParts('/', ''))).toBe('Overview · Cortex');
    expect(documentTitle(titleParts('/habits', ''))).toBe('Today · Habits · Cortex');
    expect(documentTitle(titleParts('/habits', '?tab=logs'))).toBe('Logs · Habits · Cortex');
    expect(documentTitle(titleParts('/courses', '?tab=courses'))).toBe('Courses · Cortex'); // tab label = hub label
    expect(documentTitle(titleParts('/courses/5', ''))).toBe('Course · Courses · Cortex');
    expect(documentTitle(titleParts('/nope', ''))).toBe('Page not found · Cortex');
  });

  it('sets the document title on load and never leaves the static student-os-frontend', () => {
    mount('/habits?tab=logs');
    expect(document.title).toBe('Logs · Habits · Cortex');
    expect(document.title).not.toContain('student-os-frontend');
  });

  it('does not steal focus on first load', () => {
    mount('/habits');
    expect(document.activeElement).toBe(document.body);
  });

  it('moves focus to the h1 and announces after a route change', async () => {
    mount('/');
    act(() => go('/habits'));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Habits page' })).toHaveFocus());
    expect(screen.getByTestId('live')).toHaveTextContent('Navigated to Today');
    expect(document.title).toBe('Today · Habits · Cortex');
  });

  it('waits for an h1 that is still loading, and falls back to main when there is none', async () => {
    mount('/');
    act(() => go('/bare'));
    await waitFor(() => expect(document.getElementById('main-content')).toHaveFocus(), { timeout: 3000 });
  });

  it('a tab change updates the title but moves no focus', async () => {
    mount('/habits');
    const tab = screen.getByRole('button', { name: 'tab' });
    tab.focus();
    act(() => go('/habits?tab=logs'));
    await waitFor(() => expect(document.title).toBe('Logs · Habits · Cortex'));
    expect(tab).toHaveFocus();
    expect(screen.getByTestId('live')).toHaveTextContent('');
  });

  it('moves focus to the h1 when the navigation came from a sidebar link outside main', async () => {
    mount('/');
    const sidebar = document.createElement('a');
    sidebar.href = '/habits';
    document.body.appendChild(sidebar);
    sidebar.focus();
    act(() => go('/habits'));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Habits page' })).toHaveFocus());
    sidebar.remove();
  });

  it('leaves focus alone when something inside an open dialog outside the page already took it', async () => {
    mount('/');
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const outside = document.createElement('button');
    dialog.appendChild(outside);
    document.body.appendChild(dialog);
    outside.focus();
    act(() => go('/habits'));
    await new Promise((r) => setTimeout(r, 30));
    expect(outside).toHaveFocus();
    dialog.remove();
  });

  it('useDocumentTitle names a detail page once its record loads, and not before', async () => {
    const { rerender } = render(<MemoryRouter initialEntries={['/courses/5']}><Shell /></MemoryRouter>);
    expect(document.title).toBe('Course · Courses · Cortex'); // never "Loading…"
    rerender(<MemoryRouter initialEntries={['/courses/5']}><Shell detailName="Algorithms" /></MemoryRouter>);
    await waitFor(() => expect(document.title).toBe('Algorithms · Cortex'));
  });
});
