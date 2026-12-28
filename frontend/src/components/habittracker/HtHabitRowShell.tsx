import { useState, type ReactNode } from 'react';
import { Button, StatCard, TabPanel, Tabs } from '../../design/ui';

interface Props {
  title: string;
  /** Accessible name of the All / Did Today / Overview tabs. */
  tabsLabel: string;
  total: number;
  doneToday: number;
  /** Cards for the active filter (already sorted). */
  cards: (onlyToday: boolean) => ReactNode[];
  overview: { label: string; value: ReactNode }[];
  empty: { all: { title: string; text: string }; today: { title: string; text: string } };
  onCreate: () => void;
  createLabel: string;
}

/** Shared frame of the Daily Good / Daily Bad rows: title, All / Did Today / Overview tabs, empty states. */
export const HtHabitRowShell = ({ title, tabsLabel, total, doneToday, cards, overview, empty, onCreate, createLabel }: Props) => {
  const [tab, setTab] = useState('all');
  const items = [
    { id: 'all', label: 'All', count: total },
    { id: 'today', label: 'Did Today', count: doneToday },
    { id: 'overview', label: 'Overview' },
  ];
  const list = tab === 'overview' ? [] : cards(tab === 'today');

  return (
    <section className="ht-card" aria-label={title}>
      <div className="ht-row-head">
        <h2 className="ds-title-card">{title}</h2>
        <Tabs items={items} value={tab} onChange={setTab} label={tabsLabel}>
          <TabPanel id="overview">
            <div className="ht-stats">{overview.map((o) => <StatCard key={o.label} label={o.label} value={o.value} />)}</div>
          </TabPanel>
          {['all', 'today'].map((id) => (
            <TabPanel key={id} id={id}>
              {list.length === 0 ? (
                <div className="ht-empty-block">
                  <p className="ht-empty-title">{id === 'today' ? empty.today.title : empty.all.title}</p>
                  <p className="ht-muted">{id === 'today' ? empty.today.text : empty.all.text}</p>
                  {id === 'all' && <Button variant="secondary" size="sm" onClick={onCreate}>{createLabel}</Button>}
                </div>
              ) : (
                <ul className="ht-cards">{list}</ul>
              )}
            </TabPanel>
          ))}
        </Tabs>
      </div>
    </section>
  );
};
