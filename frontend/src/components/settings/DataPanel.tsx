import { VaultDatabase } from '../../pages/VaultDatabase';
import { DataTools } from './DataTools';

/** Settings › Data (header-less tab content): export, backup and restore, then the read-only database view. */
export function DataPanel() {
  return (
    <div className="st-col is-wide">
      <DataTools />
      <VaultDatabase />
    </div>
  );
}
