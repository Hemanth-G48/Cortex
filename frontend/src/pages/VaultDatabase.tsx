import { PageState } from '../app/PageState';
import { useRequest } from '../data/useRequest';
import { Skeleton, StatCard } from '../design/ui';
import { DatabaseViewTable } from '../components/vault/DatabaseViewTable';
import { SettingsSection } from '../components/settings/SettingsUi';
import { endpoints, type DatabaseCounts, type DatabaseRow } from '../services/api';

/**
 * Settings › Data: read-only view of the local database (table counts and rows).
 * Header-less tab content: the Settings hub renders the page header.
 */
export const VaultDatabase = () => {
  const counts = useRequest<DatabaseCounts>(['vault', 'database'], () => endpoints.vault.database());
  const rows = useRequest<DatabaseRow[]>(['vault', 'database', 'rows'], () => endpoints.vault.databaseRows());

  return (
    <SettingsSection title="Database" description="A read-only look at what is stored on this machine: row counts per table and the rows themselves. Nothing here can be edited.">
      <div className="ds-stack">
        <PageState
          request={counts}
          what="table counts"
          isEmpty={(d) => Object.keys(d).length === 0}
          skeleton={<div className="st-db-counts"><Skeleton height="4.5rem" /><Skeleton height="4.5rem" /><Skeleton height="4.5rem" /></div>}
          empty={{ title: 'No tables reported' }}
        >
          {(data) => (
            <div className="st-db-counts">
              {Object.entries(data).map(([table, count]) => <StatCard key={table} label={table} value={count} />)}
            </div>
          )}
        </PageState>
        <PageState
          request={rows}
          what="database rows"
          skeleton={<Skeleton height="12rem" />}
          empty={{ title: 'No rows yet', description: 'Rows appear here as soon as you add tasks, habits or goals.' }}
        >
          {(data) => <DatabaseViewTable rows={data} />}
        </PageState>
      </div>
    </SettingsSection>
  );
};

export default VaultDatabase;
