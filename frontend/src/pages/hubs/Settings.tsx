import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Hub stub (C1): every tab renders its existing page, so each old URL works from day one.
// Owner H1 replaces a panel with its migrated, header-less component and clears `legacy`.
const panels = definePanels([
  { id: 'general', load: named(() => import('../Settings'), 'Settings') },
  { id: 'data', load: named(() => import('../VaultDatabase'), 'VaultDatabase') },
  { id: 'admin', load: named(() => import('../Admin'), 'Admin') },
]);

export const SettingsHub = () => <Hub id="settings" panels={panels} />;
