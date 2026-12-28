import { Link } from 'react-router-dom';
import { emit } from '../../data/events';
import { ChevronDown } from '../../design/icons';
import { Avatar } from '../../design/ui/Layout';
import { Popover } from '../../design/ui/Popover';
import { useProfile } from '../../hooks/useProfile';
import { ThemeSwitcher } from '../shared/ThemeSwitcher';

/** The owner chip: name, level and XP, appearance (light / dark / system + accent), Settings, shortcuts. */
export function UserMenu() {
  const { profile, loading } = useProfile();
  const name = profile?.name ?? (loading ? 'Loading profile' : 'Account');

  return (
    <Popover
      label="Account and appearance"
      placement="bottom-end"
      className="shell-pop"
      trigger={(p) => (
        <button {...p} type="button" className="shell-user" aria-label={`${name}, account and appearance`}>
          <Avatar name={name} size="sm" />
          <span className="shell-user-name">{profile?.name ?? 'Account'}</span>
          <ChevronDown size={14} aria-hidden="true" className="shell-user-chevron" />
        </button>
      )}
    >
      {({ close }) => (
        <div className="shell-usermenu">
          {profile ? (
            <div className="shell-usermenu-id">
              <Avatar name={profile.name} />
              <div>
                <div className="shell-usermenu-name">{profile.name}</div>
                <div className="shell-usermenu-meta ds-tabular">Level {profile.current_level} · {profile.total_xp.toLocaleString()} XP</div>
              </div>
            </div>
          ) : (
            <p className="shell-usermenu-meta">{loading ? 'Loading your profile…' : 'Your profile could not be loaded.'}</p>
          )}
          <div>
            <div className="shell-pop-label">Appearance</div>
            <ThemeSwitcher />
          </div>
          <ul className="shell-usermenu-links">
            <li><Link to="/settings" onClick={close}>Settings</Link></li>
            {profile?.is_admin && <li><Link to="/settings?tab=admin" onClick={close}>Curriculum admin</Link></li>}
            <li>
              <button type="button" className="shell-usermenu-btn" onClick={() => { close(); emit('shell:shortcuts'); }}>Keyboard shortcuts</button>
            </li>
          </ul>
        </div>
      )}
    </Popover>
  );
}
