import { Badge } from '../../design/ui';
import { resolveTheme, useTheme } from '../../design/theme';
import { ThemeSwitcher } from '../shared/ThemeSwitcher';
import { SettingsRow, SettingsSection } from './SettingsUi';

const MODE_TEXT = { light: 'Light', dark: 'Dark', system: 'System' } as const;

/** Settings › Appearance: hosts the design layer's ThemeSwitcher (mode and accent apply immediately and persist on this device). */
export function AppearancePanel() {
  const { pref, accent } = useTheme();
  const resolved = resolveTheme(pref);
  return (
    <div className="st-col">
      <SettingsSection
        title="Theme"
        description="Applies immediately and is remembered on this device."
        badges={<Badge tone="primary" icon={false}>{pref === 'system' ? `System (${MODE_TEXT[resolved]} now)` : MODE_TEXT[pref]}</Badge>}
      >
        <SettingsRow label="Mode and accent" description="Light, Dark, or follow your operating system. The accent colours buttons, links and focus.">
          <ThemeSwitcher />
        </SettingsRow>
        <SettingsRow label="Preview" description={`${MODE_TEXT[resolved]} mode, ${accent} accent.`}>
          <div className="st-preview" aria-label="Theme preview">
            <Badge tone="primary" variant="solid" icon={false}>Accent</Badge>
            <Badge tone="primary">Selected</Badge>
            <Badge tone="info">Info</Badge>
            <Badge tone="success">Done</Badge>
            <Badge tone="warning">Due soon</Badge>
            <Badge tone="danger">Overdue</Badge>
          </div>
        </SettingsRow>
      </SettingsSection>
    </div>
  );
}
