import { useCallback, useEffect, useState } from 'react';
import { VaultHeader } from '../components/vault';
import { DatabaseViewTable } from '../components/vault/DatabaseViewTable';
import { EmptyState } from '../components/shared/EmptyState';
import { endpoints, type DatabaseCounts, type DatabaseRow } from '../services/api';

/** Vault Database page (Phase 57 stub — fleshed out in Phase 79). */
export const VaultDatabase = () => {
  const [counts, setCounts] = useState<DatabaseCounts | null>(null);
  const [rows, setRows] = useState<DatabaseRow[] | null>(null);
  // A failed load is an error with Retry, never "Loading…" or an empty table (W3).
  const [countsError, setCountsError] = useState(false);
  const [rowsError, setRowsError] = useState(false);

  const load = useCallback(() => {
    setCountsError(false);
    setRowsError(false);
    endpoints.vault.database().then(setCounts).catch(() => setCountsError(true));
    endpoints.vault.databaseRows().then(setRows).catch(() => setRowsError(true));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div style={{ minHeight: '100vh', background: 'var(--vault-bg-main)', color: 'var(--vault-text-primary)' }}>
      <VaultHeader title="Database" />
      <div style={{ padding: 16 }}>
        {countsError ? (
          <EmptyState icon="⚠️" title="Could not load table counts" message="The database counts failed to load. Retry to try again." onRetry={load} />
        ) : !counts && <div className="vault-muted">Loading…</div>}
        {counts && (
          <div className="vault-grid">
            {Object.entries(counts).map(([table, count]) => (
              <div key={table} className="vault-card">
                <div className="vault-muted" style={{ textTransform: 'uppercase', letterSpacing: '0.04em' }}>{table}</div>
                <div className="vault-title" style={{ fontSize: 32 }}>{count}</div>
              </div>
            ))}
          </div>
        )}
        {rowsError ? (
          <div style={{ marginTop: 24 }}>
            <EmptyState icon="⚠️" title="Could not load rows" message="The database rows failed to load. Retry to try again." onRetry={load} />
          </div>
        ) : rows !== null && (
          <div style={{ marginTop: 24 }}>
            <h2>Rows</h2>
            <DatabaseViewTable rows={rows} />
          </div>
        )}
      </div>
    </div>
  );
};
