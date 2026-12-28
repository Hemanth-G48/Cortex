import { useState } from 'react';
import { ACCENTS, useTheme } from '../design/theme';
import { Plus, Search, Trash2 } from '../design/icons';
import {
  Avatar, Badge, Breadcrumb, Button, CHART_COLORS, ChartContainer, Checkbox, ConfirmDialog, Dialog, DateInput, Drawer, EmptyState, ErrorState, Field, FilterBar,
  IconButton, Input, LoadingState, Menu, PageHeader, Pagination, Popover, Radio, RadioGroup, SearchInput, SectionHeader, Select, Skeleton, SkeletonText, StatCard,
  Switch, TabPanel, Table, Tabs, Tag, Textarea, Tooltip, useToast, type Column, type SortState,
} from '../design/ui';

/** Living reference for the design layer: every primitive, its states, in light and dark side by side. Dev route (not in the nav). */

const COLOR_TOKENS: { group: string; tokens: string[] }[] = [
  { group: 'Surfaces', tokens: ['bg', 'surface', 'surface-raised', 'surface-sunken', 'surface-hover', 'surface-active'] },
  { group: 'Text and borders', tokens: ['text', 'text-secondary', 'text-muted', 'text-disabled', 'border', 'border-strong'] },
  { group: 'Primary and secondary', tokens: ['primary', 'primary-hover', 'primary-active', 'primary-subtle', 'on-primary', 'secondary', 'secondary-subtle'] },
  { group: 'Semantic', tokens: ['success', 'success-subtle', 'warning', 'warning-subtle', 'danger', 'danger-subtle', 'info', 'info-subtle', 'focus-ring'] },
  { group: 'Chart series', tokens: ['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5', 'chart-6'] },
];

interface Row { id: number; course: string; due: string; score: number }
const ROWS: Row[] = [
  { id: 1, course: 'Linear algebra', due: '2026-01-12', score: 91 },
  { id: 2, course: 'Organic chemistry', due: '2026-01-15', score: 74 },
  { id: 3, course: 'World history', due: '2026-01-20', score: 86 },
];
const COLUMNS: Column<Row>[] = [
  { id: 'course', header: 'Course', cell: (r) => r.course, sortable: true },
  { id: 'due', header: 'Due', cell: (r) => r.due, sortable: true },
  { id: 'score', header: 'Score', cell: (r) => `${r.score}%`, sortable: true, numeric: true },
];

const Block = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="ds-ref-block" aria-label={title}>
    <SectionHeader title={title} level={3} />
    {children}
  </section>
);

const Showcase = ({ mode }: { mode: 'light' | 'dark' }) => {
  const { accent } = useTheme();
  const { toast } = useToast();
  const [tab, setTab] = useState('overview');
  const [sort, setSort] = useState<SortState | null>({ columnId: 'due', direction: 'asc' });
  const [page, setPage] = useState(3);
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<null | 'dialog' | 'confirm' | 'drawer'>(null);
  const [sw, setSw] = useState(true);
  const sorted = [...ROWS].sort((a, b) => {
    const k = (sort?.columnId ?? 'due') as keyof Row;
    const d = a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0;
    return sort?.direction === 'desc' ? -d : d;
  });
  const bars = [60, 80, 45, 95, 70, 55];

  return (
    <div className="ds-ref-scope ds-theme-scope" data-theme={mode} data-accent={accent} data-testid={`scope-${mode}`}>
      <h2 className="ds-title-section">{mode === 'light' ? 'Light' : 'Dark'}</h2>

      <Block title="Colour tokens">
        {COLOR_TOKENS.map((g) => (
          <div key={g.group}>
            <p className="ds-eyebrow">{g.group}</p>
            <div className="ds-ref-swatches">
              {g.tokens.map((t) => (
                <div key={t} className="ds-ref-swatch">
                  <span className="ds-ref-chip" style={{ background: `var(--ds-${t})` }} />
                  <code className="ds-mono">--ds-{t}</code>
                </div>
              ))}
            </div>
          </div>
        ))}
      </Block>

      <Block title="Typography">
        <p className="ds-title-page">Page title 22/600</p>
        <p className="ds-title-section">Section title 16/600</p>
        <p className="ds-title-card">Card title 14/600</p>
        <p className="ds-body">Body 14/400. Readable at a sane line length for long form text in a student planner.</p>
        <p className="ds-meta">Metadata 12/400 · Updated 2 minutes ago</p>
        <p className="ds-eyebrow">Eyebrow 11/600</p>
        <p className="ds-mono ds-tabular">0123456789 tabular numerals 1,284.50 · 08:05</p>
      </Block>

      <Block title="Buttons">
        <div className="ds-row">
          {(['primary', 'secondary', 'ghost', 'danger'] as const).map((v) => (
            <Button key={v} variant={v}>{v}</Button>
          ))}
        </div>
        <div className="ds-row">
          <Button variant="primary" size="sm">Small</Button>
          <Button variant="primary">Medium</Button>
          <Button variant="primary" size="lg">Large</Button>
          <Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />}>With icon</Button>
        </div>
        <div className="ds-row">
          <Button variant="primary" className="force-hover">Hover</Button>
          <Button variant="primary" className="force-active">Active</Button>
          <Button variant="secondary" className="force-focus">Focus</Button>
          <Button variant="primary" disabled>Disabled</Button>
          <Button variant="primary" loading>Saving</Button>
          <Button variant="secondary" loading>Saving</Button>
        </div>
        <div className="ds-row">
          <IconButton aria-label="Add item" variant="secondary"><Plus size={16} /></IconButton>
          <IconButton aria-label="Search"><Search size={16} /></IconButton>
          <IconButton aria-label="Delete" variant="danger"><Trash2 size={16} /></IconButton>
          <IconButton aria-label="Loading" loading><Plus size={16} /></IconButton>
        </div>
      </Block>

      <Block title="Form controls">
        <div className="ds-ref-grid-2">
          <Field label="Title" help="Shown in lists."><Input placeholder="Read chapter 4" /></Field>
          <Field label="Course" required><Select defaultValue=""><option value="" disabled>Choose…</option><option>Physics</option><option>History</option></Select></Field>
          <Field label="Due date" error="Pick a date in the future."><DateInput /></Field>
          <Field label="Disabled" disabled><Input defaultValue="Read-only value" /></Field>
          <Field label="Focused"><Input className="force-focus" defaultValue="Focus ring" /></Field>
          <Field label="Search"><SearchInput aria-label="Search the reference" value={query} onValueChange={setQuery} placeholder="Search tasks" /></Field>
        </div>
        <Field label="Notes"><Textarea placeholder="Anything to remember…" /></Field>
        <div className="ds-row">
          <Checkbox label="Remind me" defaultChecked />
          <Checkbox label="Disabled" disabled />
          <RadioGroup legend="Priority">
            <Radio label="Low" name={`pri-${mode}`} defaultChecked />
            <Radio label="High" name={`pri-${mode}`} />
          </RadioGroup>
          <Switch label="Daily summary" description="Sent at 08:00" checked={sw} onChange={(e) => setSw(e.target.checked)} />
        </div>
      </Block>

      <Block title="Badges and tags (status is text, never colour alone)">
        <div className="ds-row">
          <Badge>Draft</Badge><Badge tone="primary">New</Badge><Badge tone="success">Done</Badge><Badge tone="warning">Due soon</Badge><Badge tone="danger">Overdue</Badge><Badge tone="info">Syncing</Badge>
        </div>
        <div className="ds-row">
          <Badge tone="success" variant="solid">Done</Badge><Badge tone="danger" variant="solid">Overdue</Badge><Badge tone="warning" variant="outline">Review</Badge>
          <Tag onRemove={() => {}}>physics</Tag><Tag>exam prep</Tag>
          <Avatar name="Ada Lovelace" size="sm" /><Avatar name="Grace Hopper" /><Avatar name="Alan Turing" size="lg" />
        </div>
      </Block>

      <Block title="Feedback states">
        <div className="ds-ref-grid-2">
          <div className="ds-stat"><EmptyState compact title="No tasks yet" description="Create your first task to see it here." action={<Button variant="primary" size="sm">New task</Button>} /></div>
          <div className="ds-stat"><ErrorState compact message="The server did not respond." onRetry={() => {}} /></div>
          <div className="ds-stat"><LoadingState compact label="Loading courses…" /></div>
          <div className="ds-stat" aria-hidden="true"><Skeleton width="50%" height="1rem" /><SkeletonText lines={3} /></div>
        </div>
      </Block>

      <Block title="Overlays">
        <div className="ds-row">
          <Tooltip content="Tooltip on hover and focus"><Button variant="secondary">Tooltip</Button></Tooltip>
          <Popover label="Filters" trigger={(p) => <Button variant="secondary" {...p}>Popover</Button>}>
            <Field label="Min score"><Input type="number" defaultValue={50} /></Field>
          </Popover>
          <Menu label="Row actions" trigger={(p) => <Button variant="secondary" {...p}>Menu</Button>} items={[{ id: 'e', label: 'Edit', onSelect: () => toast('Edit chosen', 'info') }, { id: 'd', label: 'Delete', danger: true, onSelect: () => toast('Delete chosen', 'warning') }]} />
          <Button variant="secondary" onClick={() => setDialog('dialog')}>Dialog</Button>
          <Button variant="secondary" onClick={() => setDialog('confirm')}>Confirm</Button>
          <Button variant="secondary" onClick={() => setDialog('drawer')}>Drawer</Button>
        </div>
        <div className="ds-row">
          <Button variant="ghost" onClick={() => toast('Saved', 'success')}>Toast: success</Button>
          <Button variant="ghost" onClick={() => toast('Could not save', 'error')}>Toast: error</Button>
          <Button variant="ghost" onClick={() => toast('Task deleted', 'success', { action: { label: 'Undo', onAction: () => toast('Restored', 'info') } })}>Toast: undo</Button>
        </div>
        <Dialog open={dialog === 'dialog'} title="Edit task" description="Changes are saved when you press Save." onClose={() => setDialog(null)} footer={<><Button onClick={() => setDialog(null)}>Cancel</Button><Button variant="primary" onClick={() => setDialog(null)}>Save</Button></>}>
          <Field label="Title"><Input defaultValue="Read chapter 4" /></Field>
        </Dialog>
        <ConfirmDialog open={dialog === 'confirm'} title="Delete this task?" message="This cannot be undone." tone="danger" confirmLabel="Delete" onConfirm={() => setDialog(null)} onCancel={() => setDialog(null)} />
        <Drawer open={dialog === 'drawer'} title="Task details" description="Edit without leaving the list." onClose={() => setDialog(null)} footer={<Button variant="primary" onClick={() => setDialog(null)}>Done</Button>}>
          <p className="ds-body">Drawer content scrolls independently.</p>
        </Drawer>
      </Block>

      <Block title="Navigation">
        <Breadcrumb items={[{ label: 'Courses', to: '/courses' }, { label: 'Physics', to: '/courses' }, { label: 'Week 3' }]} />
        <Tabs label={`Sections (${mode})`} value={tab} onChange={setTab} items={[{ id: 'overview', label: 'Overview' }, { id: 'notes', label: 'Notes', count: 4 }, { id: 'files', label: 'Files', disabled: true }]}>
          <TabPanel id="overview"><p className="ds-body-secondary">Overview panel.</p></TabPanel>
          <TabPanel id="notes"><p className="ds-body-secondary">Notes panel.</p></TabPanel>
        </Tabs>
        <Pagination page={page} pageCount={12} onPageChange={setPage} summary="Showing 51–75 of 300" />
      </Block>

      <Block title="Table">
        <FilterBar label="Table filters" search={<SearchInput aria-label="Filter courses" value={query} onValueChange={setQuery} placeholder="Filter" />} activeCount={query ? 1 : 0} onClear={() => setQuery('')} />
        <Table caption={`Grades (${mode})`} columns={COLUMNS} rows={sorted.filter((r) => r.course.toLowerCase().includes(query.toLowerCase()))} rowKey={(r) => r.id} sort={sort} onSortChange={setSort} stickyHeader />
        <Table caption={`Loading table (${mode})`} columns={COLUMNS} rows={[]} rowKey={(r) => r.id} loading loadingRows={2} />
        <Table caption={`Empty table (${mode})`} columns={COLUMNS} rows={[]} rowKey={(r) => r.id} empty={<EmptyState compact title="No grades yet" description="Grades appear after your first exam." />} />
      </Block>

      <Block title="Stats and chart">
        <div className="ds-ref-grid-2">
          <StatCard label="Done this week" value="18" trend={{ direction: 'up', text: '+4 vs last week' }} />
          <StatCard label="Overdue" value="3" trend={{ direction: 'up', text: '+1 vs last week', goodWhenUp: false }} hint="Oldest: 5 days" />
        </div>
        <ChartContainer title="Study time per day" summary="Thursday was the longest day at 95 minutes." height={140}>
          <div className="ds-ref-bars">
            {bars.map((h, i) => <span key={i} className="ds-ref-bar" style={{ height: `${h}%`, background: CHART_COLORS[i % CHART_COLORS.length] }} />)}
          </div>
        </ChartContainer>
      </Block>
    </div>
  );
};

export const DesignSystem = () => {
  const { resolved, accent } = useTheme();
  const [view, setView] = useState<'both' | 'current'>('both');
  return (
    <div>
      <PageHeader
        title="Design system"
        description={`Living reference for every primitive in light and dark. Current theme: ${resolved}, accent: ${accent}. Dev route: not in the navigation. Accents: ${ACCENTS.join(', ')}.`}
        actions={
          <Button variant="secondary" onClick={() => setView(view === 'both' ? 'current' : 'both')}>
            {view === 'both' ? 'Show current theme only' : 'Compare light and dark'}
          </Button>
        }
      />
      <div className={`ds-ref-compare${view === 'current' ? ' is-single' : ''}`}>
        {view === 'both' ? (
          <>
            <Showcase mode="light" />
            <Showcase mode="dark" />
          </>
        ) : (
          <Showcase mode={resolved} />
        )}
      </div>
    </div>
  );
};
