import { Hub } from '../../app/Hub';
import { definePanels, named } from '../../app/hubPanels';

// Header-less tab panels (H1): the hub renders the Page header and the tab strip.
const panels = definePanels([
  { id: 'general', legacy: false, load: named(() => import('../Settings'), 'Settings') },
  { id: 'ai', legacy: false, load: named(() => import('../../components/settings/AIPanel'), 'AIPanel') },
  { id: 'appearance', legacy: false, load: named(() => import('../../components/settings/AppearancePanel'), 'AppearancePanel') },
  { id: 'data', legacy: false, load: named(() => import('../../components/settings/DataPanel'), 'DataPanel') },
  { id: 'admin', legacy: false, load: named(() => import('../Admin'), 'Admin') },
]);

export const SettingsHub = () => <Hub id="settings" panels={panels} />;
