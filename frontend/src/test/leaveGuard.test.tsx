import { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import { LeaveGuard } from '../app/LeaveGuard';
import { ConfirmProvider } from '../design/ui/Dialog';
import { TabPanel, Tabs } from '../design/ui';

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

// The Hub renders its tab strip through design/ui Tabs (role=tab buttons, not links) with className app-hub-tabs.
const HubPage = ({ dirty }: { dirty: boolean }) => {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'a';
  const [inner, setInner] = useState('x');
  return (
    <ConfirmProvider>
      <LeaveGuard when={dirty} />
      <Tabs className="app-hub-tabs" label="Test hub sections" items={[{ id: 'a', label: 'Tab A' }, { id: 'b', label: 'Tab B' }]} value={tab} onChange={(id) => setParams({ tab: id })}>
        <TabPanel id={tab}>
          <p>panel {tab}</p>
          <Tabs label="Inner views" items={[{ id: 'x', label: 'View X' }, { id: 'y', label: 'View Y' }]} value={inner} onChange={setInner}>
            <TabPanel id={inner}><p>inner {inner}</p></TabPanel>
          </Tabs>
        </TabPanel>
      </Tabs>
      <Where />
    </ConfirmProvider>
  );
};
const mountHub = (dirty: boolean) => render(
  <MemoryRouter initialEntries={['/hub?tab=a']}>
    <Routes>
      <Route path="/hub" element={<HubPage dirty={dirty} />} />
    </Routes>
  </MemoryRouter>,
);

describe('LeaveGuard hub tab strip (plan J9)', () => {
  it('asks before a hub tab click, Keep editing stays, Discard switches tab', async () => {
    mountHub(true);
    const tabB = screen.getByRole('tab', { name: 'Tab B' });
    fireEvent.click(tabB);
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument();
    expect(where()).toBe('/hub?tab=a');
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(where()).toBe('/hub?tab=a');
    expect(screen.getByRole('tab', { name: 'Tab A' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('tab', { name: 'Tab B' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard and leave' }));
    expect(await screen.findByText('panel b')).toBeInTheDocument();
    expect(where()).toBe('/hub?tab=b');
  });

  it('asks on an arrow key move along the hub tab strip', async () => {
    mountHub(true);
    const tabA = screen.getByRole('tab', { name: 'Tab A' });
    tabA.focus();
    fireEvent.keyDown(tabA, { key: 'ArrowRight' });
    expect(await screen.findByText('Discard unsaved changes?')).toBeInTheDocument();
    expect(where()).toBe('/hub?tab=a');
    fireEvent.click(screen.getByRole('button', { name: 'Discard and leave' }));
    expect(await screen.findByText('panel b')).toBeInTheDocument();
    expect(where()).toBe('/hub?tab=b');
  });

  it('does not ask for an inner tab switch inside the hub panel', () => {
    mountHub(true);
    fireEvent.click(screen.getByRole('tab', { name: 'View Y' }));
    expect(screen.getByText('inner y')).toBeInTheDocument();
    expect(screen.queryByText('Discard unsaved changes?')).not.toBeInTheDocument();
  });

  it('switches hub tabs freely when clean', async () => {
    mountHub(false);
    fireEvent.click(screen.getByRole('tab', { name: 'Tab B' }));
    expect(await screen.findByText('panel b')).toBeInTheDocument();
    expect(where()).toBe('/hub?tab=b');
  });
});
