import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { LeaveGuard } from '../app/LeaveGuard';
import { ConfirmProvider } from '../design/ui/Dialog';

const Where = () => { const l = useLocation(); return <output data-testid="where">{l.pathname + l.search}</output>; };
const Page = ({ dirty }: { dirty: boolean }) => (
  <ConfirmProvider>
    <LeaveGuard when={dirty} />
    <Link to="/other">Other page</Link>
    <Link to="/?note=2">Another note</Link>
    <Link to="/hub?tab=b">Other tab</Link>
    <Where />
  </ConfirmProvider>
);
const mount = (dirty: boolean) => render(
  <MemoryRouter initialEntries={['/']}>
    <Routes>
      <Route path="/" element={<Page dirty={dirty} />} />
      <Route path="*" element={<p>Elsewhere</p>} />
    </Routes>
  </MemoryRouter>,
);
const where = () => screen.getByTestId('where').textContent;

describe('LeaveGuard (CR-E4-1, F1-1, F2-5, H1-1)', () => {
  it('asks before leaving with unsaved edits; Keep editing stays, Discard leaves', async () => {
    mount(true);
    fireEvent.click(screen.getByRole('link', { name: 'Other page' }));
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument();
    expect(where()).toBe('/');
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(where()).toBe('/');
    fireEvent.click(screen.getByRole('link', { name: 'Other page' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard and leave' }));
    expect(await screen.findByText('Elsewhere')).toBeInTheDocument();
  });

  it('asks on a hub tab switch too', async () => {
    mount(true);
    fireEvent.click(screen.getByRole('link', { name: 'Other tab' }));
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument();
  });

  it('lets an in-page query change and a clean page through without asking', () => {
    mount(true);
    fireEvent.click(screen.getByRole('link', { name: 'Another note' }));
    expect(where()).toBe('/?note=2');
    expect(screen.queryByText('Discard unsaved changes?')).not.toBeInTheDocument();
  });

  it('a clean page navigates freely', () => {
    mount(false);
    fireEvent.click(screen.getByRole('link', { name: 'Other page' }));
    expect(screen.getByText('Elsewhere')).toBeInTheDocument();
  });

  it('registers the reload warning while dirty', () => {
    mount(true);
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });
});
