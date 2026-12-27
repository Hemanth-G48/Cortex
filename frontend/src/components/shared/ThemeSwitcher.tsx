import { ACCENTS, setAccent, setThemePref, useTheme, type Accent, type ThemePref } from '../../design/theme';
import { Monitor, Moon, Sun } from '../../design/icons';

const MODES: { id: ThemePref; label: string; icon: typeof Sun }[] = [
  { id: 'light', label: 'Light', icon: Sun },
  { id: 'dark', label: 'Dark', icon: Moon },
  { id: 'system', label: 'System', icon: Monitor },
];

const ACCENT_LABEL: Record<Accent, string> = { indigo: 'Indigo', blue: 'Blue', teal: 'Teal', green: 'Green', rose: 'Rose', amber: 'Amber' };

/**
 * Appearance control: Light / Dark / System plus six curated accents. Replaces the nine legacy "themes"
 * (DESIGN_SYSTEM.md §3). Choices persist in localStorage and apply before first paint (index.html).
 */
export const ThemeSwitcher = () => {
  const { pref, accent } = useTheme();
  return (
    <div className="theme-switcher" role="group" aria-label="Appearance">
      <div className="theme-switcher-modes">
        {MODES.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" className={`theme-switcher-btn${pref === id ? ' active' : ''}`} aria-pressed={pref === id} onClick={() => setThemePref(id)}>
            <Icon size={14} aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>
      <div className="theme-switcher-accents" role="group" aria-label="Accent colour">
        {ACCENTS.map((a) => (
          <button
            key={a}
            type="button"
            className="theme-accent"
            style={{ background: `var(--ds-swatch-${a})` }}
            aria-label={`${ACCENT_LABEL[a]} accent`}
            aria-pressed={accent === a}
            title={ACCENT_LABEL[a]}
            onClick={() => setAccent(a)}
          />
        ))}
      </div>
    </div>
  );
};
