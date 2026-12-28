import { Link } from 'react-router-dom';
import { Badge, Button, ErrorState, StatCard } from '../design/ui';
import { RefreshCw } from '../design/icons';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { invalidate } from '../data/cache';
import { useRequest } from '../data/useRequest';
import { endpoints } from '../services/api';
import { WeeklyCalendar } from '../components/rpg/WeeklyCalendar';
import { QcProgress } from '../components/shared/widgets/Progress';
import { useCharacter, useLifeAreas, useMissions, useOwnerId, useQuests, useRewardsClaimed, xpLevel } from '../components/questcentre/qcData';
import { areaDocCount } from '../utils/vaultDomains';
import '../components/questcentre/quest-centre.css';

function relativeTime(dateStr: string | null | undefined): string {
  if (!dateStr) return 'unknown';
  const mins = Math.floor((Date.now() - new Date(dateStr).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

interface Activity { id: string; kind: string; title: string; detail: string; timestamp: string | null }

/** Weekly planner tab: progress at a glance, the weekly calendar, life areas and recent activity. */
export const RPGDashboard = () => {
  const userId = useOwnerId();
  const character = useCharacter(userId);
  const quests = useQuests();
  const missions = useMissions();
  const areas = useLifeAreas();
  // Defect #83: vault domains so each life area can show a doc count. Optional: a failure just hides the count.
  const domains = useRequest(['kb', 'domains'], () => endpoints.kb.domains().then((r) => r.domains));
  const claimed = useRewardsClaimed();

  const refresh = () => ['character', 'quests', 'missions', 'life-areas', 'kb', 'schedule', 'rewards', 'quest-centre'].forEach((k) => invalidate([k]));
  usePageActions(<Button variant="secondary" leadingIcon={<RefreshCw size={16} aria-hidden="true" />} onClick={refresh}>Refresh</Button>);

  const statsFailed = [character, quests, missions].find((r) => r.status === 'error');
  const statsLoading = [character, quests, missions].some((r) => r.status === 'loading');
  const qs = quests.data ?? [];
  const ms = missions.data ?? [];
  const doneQ = qs.filter((q) => q.status === 'Completed').length;
  const doneM = ms.filter((m) => m.status === 'Completed').length;
  const char = character.data;

  const feedRequests = [quests, missions, claimed];
  const activities: Activity[] = [
    ...qs.filter((q) => q.status === 'Completed').map((q) => ({ id: `q-${q.id}`, kind: 'Quest completed', title: q.title, detail: `+${q.xp_reward} XP`, timestamp: q.updated_at })),
    ...ms.filter((m) => m.status === 'Completed').map((m) => ({ id: `m-${m.id}`, kind: 'Mission completed', title: m.title, detail: `+${m.xp_reward} XP`, timestamp: m.updated_at })),
    ...(claimed.data ?? []).map((r) => ({ id: `r-${r.id}`, kind: 'Reward claimed', title: r.title, detail: `−${r.xp_cost} XP`, timestamp: r.claimed_date })),
  ].sort((a, b) => (b.timestamp ? new Date(b.timestamp).getTime() : 0) - (a.timestamp ? new Date(a.timestamp).getTime() : 0));

  return (
    <div className="qc-page">
      {statsFailed ? (
        <ErrorState title="Couldn't load your progress" message={statsFailed.error?.userMessage} onRetry={() => [character, quests, missions].forEach((r) => r.status === 'error' && r.reload())} compact />
      ) : (
        <div className="qc-stats">
          <StatCard label="Level" value={char?.level ?? '—'} loading={statsLoading} />
          <StatCard label="XP to next level" value={char ? xpLevel(char.xp).toNext : '—'} loading={statsLoading} />
          <StatCard label="Active quests" value={qs.length - doneQ} loading={statsLoading} />
          <StatCard label="Completed" value={`${doneQ} / ${doneM}`} hint="quests / missions" loading={statsLoading} />
        </div>
      )}

      <WeeklyCalendar />

      <div className="qc-overview">
        <section className="qc-card" aria-label="Life areas">
          <h2 className="qc-card-title">Life areas</h2>
          <PageState
            request={areas}
            what="life areas"
            empty={{ title: 'No life areas configured yet.', action: <Link to="/life-planner?tab=areas" className="app-link-button">Set up life areas</Link> }}
          >
            {(list) => (
              <ul className="qc-areas">
                {list.map((a) => {
                  const docs = areaDocCount(a.name, domains.data ?? []);
                  return (
                    <li key={a.id} className="qc-area">
                      <QcProgress value={Math.round(a.progress_percent || 0)} max={100} label={a.name} valueText={`${Math.round(a.progress_percent || 0)}%`} showLabel tone="success" />
                      {docs !== null && <span className="qc-stat-hint">{docs} vault documents</span>}
                    </li>
                  );
                })}
              </ul>
            )}
          </PageState>
        </section>

        <section className="qc-card" aria-label="Activity feed">
          <h2 className="qc-card-title">Activity feed</h2>
          {feedRequests.some((r) => r.status === 'error') ? (
            <ErrorState title="Couldn't load activity" onRetry={() => feedRequests.forEach((r) => r.status === 'error' && r.reload())} compact />
          ) : feedRequests.some((r) => r.status === 'loading') ? (
            <p className="qc-note" aria-busy="true">Loading activity…</p>
          ) : activities.length === 0 ? (
            <p className="qc-note">No activity yet. Complete a quest or mission to see it here.</p>
          ) : (
            <ul className="qc-feed">
              {activities.slice(0, 10).map((a) => (
                <li key={a.id} className="qc-feed-item">
                  <span className="qc-feed-title">{a.title}</span>
                  <span className="qc-feed-time">{relativeTime(a.timestamp)}</span>
                  <span className="qc-feed-detail"><Badge tone="neutral">{a.kind}</Badge> {a.detail}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
};
