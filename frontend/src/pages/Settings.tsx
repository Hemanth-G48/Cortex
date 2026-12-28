import { Link } from 'react-router-dom';
import { useRequest } from '../data/useRequest';
import { Avatar, Skeleton } from '../design/ui';
import { endpoints } from '../services/api';
import type { EnrollmentSummary } from '../services/api';
import GoogleSyncCard from '../components/settings/GoogleSyncCard';
import { LearningPreferences } from '../components/kb/LearningPreferences';
import { SettingsRow, SettingsSection } from '../components/settings/SettingsUi';
import { useProfile } from '../hooks/useProfile';

/** Settings › General (header-less tab content): profile, learning preferences, Google sync, about. */
export const Settings = () => {
  // Single-owner app: the owner profile (no login).
  const { profile: user } = useProfile();
  // Same key as the Overview enrolment badge, so the request is shared.
  const enrollment = useRequest<EnrollmentSummary>(['enrollment', 'summary'], () => endpoints.enrollment.summary(), { retry: false });
  const name = user?.name ?? 'Student';
  const e = enrollment.data;

  return (
    <div className="st-col">
      <SettingsSection title="Profile">
        <div className="st-profile">
          <Avatar name={name} size="lg" />
          <div>
            <div className="st-profile-name">{name}</div>
            <p className="st-stats">
              <span>Level <strong>{user?.current_level ?? '—'}</strong></span>
              <span><strong>{user?.total_xp ?? 0}</strong> XP</span>
              <span><strong>{user?.current_streak ?? 0}</strong>-day streak</span>
            </p>
          </div>
        </div>
        <SettingsRow label="Institution and program" description="Used to show your curriculum, materials and quiz progress.">
          {enrollment.status === 'loading' ? (
            <Skeleton width="14rem" height="1.25rem" />
          ) : enrollment.status === 'error' ? (
            <p className="st-muted" role="status">Couldn't load your enrolment: {enrollment.error?.userMessage}</p>
          ) : (
            <p className="st-inline">
              {e?.institution_name ? <span>{e.institution_name} · {e.program_name}</span> : <span className="st-muted">Not set yet</span>}
            </p>
          )}
          <Link className="st-link" to="/complete-profile">{e?.institution_name ? 'Change institution or program' : 'Set up institution and program'}</Link>
        </SettingsRow>
      </SettingsSection>

      <LearningPreferences />

      <GoogleSyncCard />

      <SettingsSection title="About">
        <SettingsRow label="Version"><span>Cortex · Student Life OS</span></SettingsRow>
        <SettingsRow label="Keyboard shortcuts"><span className="st-muted">Press <kbd>?</kbd> anywhere to see them</span></SettingsRow>
      </SettingsSection>
    </div>
  );
};

export default Settings;
