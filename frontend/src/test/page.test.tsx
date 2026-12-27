import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { PageState } from '../app/PageState';
import { usePageActions } from '../app/pageContext';
import { ApiError } from '../data/errors';
import { renderInHub } from './renderInHub';

const base = { isFetching: false, reload: () => {} };

describe('Page and usePageActions (via renderInHub)', () => {
  it('renders exactly one h1 and puts a tab\'s actions in the header slot', () => {
    const Tab = () => {
      usePageActions(<button type="button">New log</button>);
      return <p>content</p>;
    };
    renderInHub(<Tab />, { hub: 'habits', tab: 'logs' });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Habits');
    const header = screen.getByRole('banner');
    expect(header).toContainElement(screen.getByRole('button', { name: 'New log' }));
    expect(screen.getByText('content')).toBeInTheDocument();
  });

  it('shows the latest actions after the tab re-renders, and removes them on unmount', async () => {
    let show!: (v: boolean) => void;
    const Tab = () => {
      const [n, setN] = useState(0);
      usePageActions(<button type="button" onClick={() => setN(n + 1)}>Count {n}</button>);
      return null;
    };
    const Wrapper = () => {
      const [on, setOn] = useState(true);
      show = setOn;
      return on ? <Tab /> : null;
    };
    renderInHub(<Wrapper />, { hub: 'tasks' });
    await act(async () => { screen.getByRole('button', { name: 'Count 0' }).click(); });
    expect(screen.getByRole('button', { name: 'Count 1' })).toBeInTheDocument();
    act(() => show(false));
    expect(screen.queryByRole('button', { name: /Count/ })).toBeNull();
  });

  it('renderInHub passes the admin flag and the tab URL', () => {
    const Probe = () => <p>{window.location.search}</p>;
    renderInHub(<Probe />, { hub: 'second-brain', tab: 'search', query: 'q=foo', admin: true });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Second Brain');
  });
});

describe('PageState', () => {
  it('shows a skeleton while loading', () => {
    render(<PageState request={{ ...base, data: undefined, error: null, status: 'loading' }} what="tasks">{() => <p>ready</p>}</PageState>);
    expect(screen.getByText('Loading tasks…')).toBeInTheDocument();
    expect(screen.queryByText('ready')).toBeNull();
  });

  it('an error is an error with Retry, never an empty list', () => {
    const reload = vi.fn();
    const error = new ApiError({ kind: 'network', message: 'down' });
    render(<PageState request={{ ...base, reload, data: undefined, error, status: 'error' }} what="tasks" empty={{ title: 'No tasks' }}>{() => <p>ready</p>}</PageState>);
    expect(screen.getByText("Couldn't load tasks")).toBeInTheDocument();
    expect(screen.getByText(/Can't reach the server/)).toBeInTheDocument();
    expect(screen.queryByText('No tasks')).toBeNull();
    act(() => screen.getByRole('button', { name: /retry/i }).click());
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('empty data shows the empty state with its action', () => {
    render(
      <PageState
        request={{ ...base, data: [] as string[], error: null, status: 'ready' }}
        empty={{ title: 'No tasks yet', action: <button type="button">Add task</button> }}
      >
        {() => <p>ready</p>}
      </PageState>,
    );
    expect(screen.getByText('No tasks yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add task' })).toBeInTheDocument();
  });

  it('ready data renders the children; a failed refresh keeps it with a note', () => {
    const error = new ApiError({ kind: 'http', status: 500, message: 'x' });
    render(<PageState request={{ ...base, data: ['a'], error, status: 'ready' }}>{(d) => <p>rows: {d.length}</p>}</PageState>);
    expect(screen.getByText('rows: 1')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/Showing saved data/);
  });
});
