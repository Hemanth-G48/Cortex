import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { createRef, useState } from 'react';
import {
  Avatar, Badge, Breadcrumb, Button, ChartContainer, EmptyState, ErrorState, FilterBar, LoadingState, PageHeader, Pagination, SectionHeader,
  Skeleton, StatCard, TabPanel, Table, Tabs, Tag, type Column, type SortState,
} from '../design/ui';

interface Row { id: number; name: string; score: number }
const rows: Row[] = [{ id: 1, name: 'Algebra', score: 90 }, { id: 2, name: 'Biology', score: 72 }];
const columns: Column<Row>[] = [
  { id: 'name', header: 'Course', cell: (r) => r.name, sortable: true },
  { id: 'score', header: 'Score', cell: (r) => r.score, sortable: true, numeric: true },
];

describe('Table', () => {
  it('is a named, focusable scroll region with a real table, scoped headers and body rows', () => {
    render(<Table caption="Grades" columns={columns} rows={rows} rowKey={(r) => r.id} />);
    const region = screen.getByRole('region', { name: 'Grades' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('table', { name: 'Grades' })).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader')).toHaveLength(2);
    expect(screen.getAllByRole('row')).toHaveLength(3);
  });

  it('sortable headers are buttons, report asc then desc, and expose aria-sort', () => {
    const Demo = () => {
      const [sort, setSort] = useState<SortState | null>(null);
      return <Table caption="Grades" columns={columns} rows={rows} rowKey={(r) => r.id} sort={sort} onSortChange={setSort} />;
    };
    render(<Demo />);
    const th = screen.getByRole('columnheader', { name: /Course/ });
    expect(th).toHaveAttribute('aria-sort', 'none');
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Course' }));
    expect(th).toHaveAttribute('aria-sort', 'ascending');
    fireEvent.click(screen.getByRole('button', { name: 'Sort by Course' }));
    expect(th).toHaveAttribute('aria-sort', 'descending');
  });

  it('loading shows skeleton rows (hidden from AT) and no data rows; empty shows the empty state', () => {
    const { rerender } = render(<Table caption="Grades" columns={columns} rows={rows} rowKey={(r) => r.id} loading loadingRows={3} />);
    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('Algebra')).not.toBeInTheDocument();
    expect(document.querySelectorAll('.ds-skeleton')).toHaveLength(6);
    rerender(<Table caption="Grades" columns={columns} rows={[]} rowKey={(r) => r.id} empty={<EmptyState title="No grades yet" />} />);
    expect(screen.getByText('No grades yet')).toBeInTheDocument();
  });

  it('numeric columns are right aligned with tabular numerals; sticky header class is opt-in', () => {
    render(<Table caption="Grades" columns={columns} rows={rows} rowKey={(r) => r.id} stickyHeader />);
    expect(screen.getByText('90').closest('td')).toHaveClass('is-numeric', 'ds-tabular');
    expect(screen.getByRole('table')).toHaveClass('is-sticky');
  });

  it('row click callback receives the row', () => {
    const onRowClick = vi.fn();
    render(<Table caption="Grades" columns={columns} rows={rows} rowKey={(r) => r.id} onRowClick={onRowClick} />);
    fireEvent.click(screen.getByText('Biology'));
    expect(onRowClick).toHaveBeenCalledWith(rows[1]);
  });
});

describe('Pagination', () => {
  it('marks the current page, disables Previous on page 1, and pages through', () => {
    const onPageChange = vi.fn();
    render(<Pagination page={1} pageCount={5} onPageChange={onPageChange} summary="1–25 of 120" />);
    expect(screen.getByRole('navigation', { name: 'Pagination' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Page 1' })).toHaveAttribute('aria-current', 'page');
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(onPageChange).toHaveBeenCalledWith(2);
    fireEvent.click(screen.getByRole('button', { name: 'Page 4' }));
    expect(onPageChange).toHaveBeenCalledWith(4);
  });

  it('collapses long ranges with ellipses and always shows first and last', () => {
    render(<Pagination page={10} pageCount={20} onPageChange={() => {}} />);
    for (const n of [1, 9, 10, 11, 20]) expect(screen.getByRole('button', { name: `Page ${n}` })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Page 5' })).not.toBeInTheDocument();
    expect(screen.getAllByText('…')).toHaveLength(2);
  });

  it('renders nothing for a single page without a summary', () => {
    const { container } = render(<Pagination page={1} pageCount={1} onPageChange={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('Tabs', () => {
  const Demo = () => {
    const [v, setV] = useState('a');
    return (
      <Tabs label="Sections" value={v} onChange={setV} items={[{ id: 'a', label: 'Overview' }, { id: 'b', label: 'Notes', count: 3 }, { id: 'c', label: 'Locked', disabled: true }, { id: 'd', label: 'Files' }]}>
        <TabPanel id="a">Panel A</TabPanel>
        <TabPanel id="b">Panel B</TabPanel>
        <TabPanel id="d">Panel D</TabPanel>
      </Tabs>
    );
  };

  it('uses tablist/tab/tabpanel semantics with roving tabindex and linked ids', () => {
    render(<Demo />);
    expect(screen.getByRole('tablist', { name: 'Sections' })).toBeInTheDocument();
    const a = screen.getByRole('tab', { name: 'Overview' });
    expect(a).toHaveAttribute('aria-selected', 'true');
    expect(a).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('tab', { name: /Notes/ })).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName('Overview');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Panel A');
  });

  it('arrow keys move and select, skip disabled tabs, wrap; Home/End jump', () => {
    render(<Demo />);
    const list = screen.getByRole('tablist');
    fireEvent.keyDown(list, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: /Notes/ })).toHaveFocus();
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Panel B');
    fireEvent.keyDown(list, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Files' })).toHaveFocus();
    fireEvent.keyDown(list, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveFocus();
    fireEvent.keyDown(list, { key: 'End' });
    expect(screen.getByRole('tab', { name: 'Files' })).toHaveFocus();
    fireEvent.keyDown(list, { key: 'Home' });
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveFocus();
  });
});

describe('Breadcrumb', () => {
  it('links earlier crumbs and marks the last as the current page', () => {
    render(
      <MemoryRouter>
        <Breadcrumb items={[{ label: 'Courses', to: '/courses' }, { label: 'Physics', to: '/courses/1' }, { label: 'Week 3' }]} />
      </MemoryRouter>,
    );
    const nav = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(nav).getByRole('link', { name: 'Courses' })).toHaveAttribute('href', '/courses');
    expect(within(nav).getByText('Week 3')).toHaveAttribute('aria-current', 'page');
    expect(within(nav).queryByRole('link', { name: 'Week 3' })).not.toBeInTheDocument();
  });
});

describe('Badge and Tag', () => {
  it('status is carried by TEXT plus an icon, never colour alone', () => {
    render(<><Badge tone="danger">Overdue</Badge><Badge tone="success">Done</Badge><Badge>Draft</Badge></>);
    expect(screen.getByText('Overdue')).toHaveClass('ds-badge-danger');
    expect(screen.getByText('Overdue').querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('Draft').querySelector('svg')).toBeNull();
  });

  it('Tag remove button names the tag', () => {
    const onRemove = vi.fn();
    render(<Tag onRemove={onRemove}>physics</Tag>);
    fireEvent.click(screen.getByRole('button', { name: 'Remove physics' }));
    expect(onRemove).toHaveBeenCalled();
  });
});

describe('feedback states', () => {
  it('EmptyState: title, description and the next-step action', () => {
    render(<EmptyState title="No tasks" description="Create your first task." action={<Button>New task</Button>} />);
    expect(screen.getByText('No tasks')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New task' })).toBeInTheDocument();
  });

  it('ErrorState is an alert with a working Retry', () => {
    const onRetry = vi.fn();
    render(<ErrorState message="Could not load tasks." onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load tasks.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('ErrorState without a retry handler shows no button; retrying marks it busy', () => {
    const { rerender } = render(<ErrorState />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    rerender(<ErrorState onRetry={() => {}} retrying />);
    expect(screen.getByRole('button', { name: 'Retry' })).toHaveAttribute('aria-busy', 'true');
  });

  it('LoadingState is a status region; Skeleton is hidden from assistive tech', () => {
    render(<><LoadingState label="Loading courses…" /><Skeleton /></>);
    expect(screen.getByRole('status')).toHaveTextContent('Loading courses…');
    expect(document.querySelector('.ds-skeleton')).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('page structure', () => {
  it('PageHeader renders the single h1 with description, breadcrumb and actions', () => {
    render(<MemoryRouter><PageHeader title="Tasks" description="Everything due soon." breadcrumb={<Breadcrumb items={[{ label: 'Home', to: '/' }, { label: 'Tasks' }]} />} actions={<Button variant="primary">New task</Button>} /></MemoryRouter>);
    expect(screen.getByRole('heading', { level: 1, name: 'Tasks' })).toBeInTheDocument();
    expect(screen.getByText('Everything due soon.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New task' })).toBeInTheDocument();
  });

  it('PageHeader h1 is a programmatic focus target (titleRef + tabIndex -1) for route-change focus', () => {
    const ref = createRef<HTMLHeadingElement>();
    render(<PageHeader title="Tasks" titleRef={ref} />);
    expect(ref.current).toBe(screen.getByRole('heading', { level: 1 }));
    ref.current?.focus();
    expect(document.activeElement).toBe(ref.current);
  });

  it('SectionHeader uses the requested heading level', () => {
    render(<SectionHeader title="Upcoming" level={3} />);
    expect(screen.getByRole('heading', { level: 3, name: 'Upcoming' })).toBeInTheDocument();
  });

  it('StatCard shows trend as arrow + words, and a loading skeleton', () => {
    const { rerender } = render(<StatCard label="Done this week" value="12" trend={{ direction: 'up', text: '+3 vs last week' }} />);
    expect(screen.getByText('12')).toHaveClass('ds-tabular');
    expect(screen.getByText('+3 vs last week').parentElement).toHaveClass('is-good');
    rerender(<StatCard label="Overdue" value="4" trend={{ direction: 'up', text: '+2', goodWhenUp: false }} />);
    expect(screen.getByText('+2').parentElement).toHaveClass('is-bad');
    rerender(<StatCard label="Done" value="12" loading />);
    expect(screen.queryByText('12')).not.toBeInTheDocument();
  });

  it('FilterBar is a labelled search region; clear appears with active filters', () => {
    const onClear = vi.fn();
    render(<FilterBar activeCount={2} onClear={onClear} search={<input aria-label="Search" />}><button type="button">Status</button></FilterBar>);
    expect(screen.getByRole('search', { name: 'Filters' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters (2)' }));
    expect(onClear).toHaveBeenCalled();
  });

  it('Avatar: initials with an accessible name, or an image with alt', () => {
    const { rerender } = render(<Avatar name="Ada Lovelace" />);
    expect(screen.getByRole('img', { name: 'Ada Lovelace' })).toHaveTextContent('AL');
    rerender(<Avatar name="Ada Lovelace" src="/a.png" />);
    expect(screen.getByAltText('Ada Lovelace')).toBeInTheDocument();
  });

  it('ChartContainer: titled figure whose summary is the accessible description, with an optional data table', () => {
    render(<ChartContainer title="Study time" summary="Study time rose 12% this week." dataTable={<table><tbody><tr><td>Mon</td></tr></tbody></table>}><svg /></ChartContainer>);
    const fig = screen.getByRole('figure', { name: 'Study time' });
    expect(fig).toHaveAccessibleDescription('Study time rose 12% this week.');
    expect(screen.getByText('View data as table')).toBeInTheDocument();
  });
});
