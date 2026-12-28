import { Button } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import { HT_REFRESH } from '../../hooks/useHabitTrackerData';
import type { Reward } from '../../services/api';

interface Props {
  rewards: Reward[];
  totalXp: number;
  onClaimed?: () => void;
}

/** Rewards list: cost as text and a Claim button that is enabled only when you have the XP. */
export const HtRewards = ({ rewards, totalXp, onClaimed }: Props) => {
  const claim = useMutation((r: Reward) => endpoints.rewards.claim(r.id, 1), {
    invalidate: HT_REFRESH,
    success: (_res, r) => `Reward claimed: ${r.title}`,
    error: "Couldn't claim the reward",
  });

  return (
    <section className="ht-card" aria-labelledby="ht-rewards-title">
      <h2 id="ht-rewards-title" className="ds-title-card">Rewards</h2>
      {rewards.length === 0 ? (
        <p className="ht-empty">No rewards available — earn XP to unlock.</p>
      ) : (
        <ul className="ht-rewards-list">
          {rewards.map((r) => {
            const affordable = totalXp >= r.xp_cost;
            return (
              <li key={r.id} className="ht-reward-item">
                {r.image_url && <img className="ht-reward-thumb" src={r.image_url} alt="" />}
                <div className="ht-reward-body">
                  <span className="ht-reward-name">{r.title}</span>
                  <span className="ht-muted">XP Needed: {r.xp_cost}{affordable ? '' : ` · ${r.xp_cost - totalXp} more to go`}</span>
                </div>
                <Button
                  size="sm"
                  variant={affordable ? 'primary' : 'secondary'}
                  disabled={!affordable || claim.isPending}
                  onClick={() => void claim.mutate(r).then((res) => { if (res.ok) onClaimed?.(); })}
                  aria-label={`Claim ${r.title} for ${r.xp_cost} XP`}
                >
                  Claim Reward
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
