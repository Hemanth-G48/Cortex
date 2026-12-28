import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, Link, MemoryRouter, RouterProvider } from 'react-router-dom';
import { LeaveGuard } from '../app/LeaveGuard';
import { ConfirmProvider } from '../design/ui/Dialog';

const Page = ({ dirty }: { dirty: boolean }) => (
  <ConfirmProvider>
    <LeaveGuard when={dirty} />
    <Link to="/other">Other page</Link>
    <Link to="/?note=2">Another note</Link>
  </ConfirmProvider>
);
const mount = (dirty: boolean) => {
  const router = createMemoryRouter([{ path: '/', element: <Page dirty={dirty} /> }, { path: '/other', element: <p>Other</p> }]);
  render(<RouterProvider router={router} />);
  return router;
};

describe('LeaveGuard (CR-E4-1, F1-1, F2-5, H1-1)', () => {
  it('asks before leaving with unsaved edits; Keep editing stays, Discard leaves', async () => {
    const router = mount(true);
    fireEvent.click(screen.getByRole('link', { name: 'Other page' }));
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(router.state.location.pathname).toBe('/');
    fireEvent.click(screen.getByRole('link', { name: 'Other page' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard and leave' }));
    expect(await screen.findByText('Other')).toBeInTheDocument();
  });

  it('lets a clean page and an in-page query change through without asking', () => {
    const router = mount(true);
    fireEvent.click(screen.getByRole('link', { name: 'Another note' }));
    expect(router.state.location.search).toBe('?note=2');
    expect(screen.queryByText('Discard unsaved changes?')).not.toBeInTheDocument();
    const clean = mount(false);
    fireEvent.click(screen.getAllByRole('link', { name: 'Other page' })[1]);
    expect(clean.state.location.pathname).toBe('/other');
  });

  it('under a plain MemoryRouter it only registers the reload warning (no crash)', () => {
    render(<MemoryRouter><LeaveGuard when /></MemoryRouter>);
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });
});
