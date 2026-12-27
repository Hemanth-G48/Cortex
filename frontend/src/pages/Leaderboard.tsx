import { useState } from 'react';
import { Badge, Button } from '../design/ui';
import { PageState } from '../app/PageState';
import { useRequest } from '../data/useRequest';
import { endpoints } from '../services/api';
import type { LeaderboardEntry } from '../services/api';
import { useMastery } from '../components/questcentre/qcData';
import '../components/questcentre/quest-centre.css';

const LIMITS = [10, 20, 50];

/** Leaderboard tab: rank, level, streak and XP, with your own row marked in words as well as colour. */
export const Leaderboard = () => {
  const [limit, setLimit] = useState(20);
  const board = useRequest(['leaderboard', limit], () => endpoints.leaderboard.list(limit));
  // Defect #76: XP alone hides vault work — show the mastery breakdown too (optional).
  const mastery = useMastery().data;
  const me = board.data?.me;

  return (
    <div className="qc-page">
      {me && (
        <section className="qc-card" aria-label="Your rank">
          <h2 className="qc-card-title">You're #{me.rank} of {me.total_users} students</h2>
          <p className="qc-card-sub">Top {me.percentile}% · {me.total_xp.toLocaleString()} XP</p>
          {mastery && mastery.topics_total > 0 && (
            <p className="qc-note">
              Vault mastery <strong>{mastery.score_pct}%</strong> ({mastery.topics_mastered}/{mastery.topics_total} topics strong · {mastery.hours_logged}h logged)
            </p>
          )}
        </section>
      )}

      <div className="qc-toolbar" role="group" aria-label="Leaderboard size">
        {LIMITS.map((n) => (
          <Button key={n} variant={limit === n ? 'primary' : 'secondary'} size="sm" aria-pressed={limit === n} onClick={() => setLimit(n)}>Top {n}</Button>
        ))}
      </div>

      <PageState
        request={board}
        what="the leaderboard"
        isEmpty={(d) => d.items.length === 0}
        empty={{ title: 'No XP yet', description: 'Earn XP by completing quests, habits, and study sessions — then check back to see where you rank.' }}
      >
        {(data) => (
          <ol className="qc-card qc-card-flush qc-board" aria-label="Leaderboard">
            {data.items.map((e: LeaderboardEntry) => (
              <li key={e.user_id} className={`qc-board-row${e.me ? ' is-me' : ''}`}>
                <span className="qc-board-rank">#{e.rank}</span>
                <div>
                  <div className="qc-board-name">{e.name}{e.me && <Badge tone="primary">you</Badge>}</div>
                  <div className="qc-board-meta">Lv {e.level}{e.avatar_class ? ` · ${e.avatar_class}` : ''} · {e.current_streak} day streak</div>
                </div>
                <span className="qc-board-xp">{e.total_xp.toLocaleString()} XP</span>
              </li>
            ))}
          </ol>
        )}
      </PageState>
    </div>
  );
};
