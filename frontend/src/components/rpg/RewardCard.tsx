import { Badge, Button, useConfirm } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { Reward } from '../../services/api';
import { XP_KEYS, useOwnerId } from '../questcentre/qcData';
import '../questcentre/quest-centre.css';

interface Props {
  reward: Reward;
  /** XP balance when known; unknown means the server decides on claim. */
  balance: number | null;
  onEdit: (r: Reward) => void;
}

/** One reward. Claiming asks first (it states the cost) and the XP change always comes from the server. */
export const RewardCard = ({ reward, balance, onEdit }: Props) => {
  const confirm = useConfirm();
  const ownerId = useOwnerId();
  const claimed = !reward.is_available || !!reward.claimed_date;
  const short = balance != null && balance < reward.xp_cost;

  const claim = useMutation(() => endpoints.rewards.claim(reward.id, ownerId), {
    invalidate: [...XP_KEYS],
    success: () => 'Reward claimed!',
    error: "Couldn't claim the reward",
  });
  const del = useMutation(() => endpoints.rewards.delete(reward.id), { invalidate: [['rewards']], success: 'Reward deleted', error: "Couldn't delete the reward" });

  const doClaim = async () => {
    const ok = await confirm({
      title: `Claim “${reward.title}”?`,
      message: `This spends ${reward.xp_cost} XP${balance != null ? ` of your ${balance} XP` : ''}. It cannot be undone.`,
      confirmLabel: `Claim for ${reward.xp_cost} XP`,
    });
    if (ok) await claim.mutate();
  };
  const remove = async () => {
    if (await confirm({ title: `Delete “${reward.title}”?`, message: 'This permanently removes the reward. It cannot be undone.', confirmLabel: 'Delete', tone: 'danger' })) await del.mutate();
  };

  return (
    <li className={`qc-card qc-item${claimed ? ' is-done' : ''}`}>
      <div className="qc-item-head">
        <h3 id={`reward-${reward.id}-title`} className="qc-item-title">{reward.title}</h3>
        <Badge tone="info">{reward.xp_cost} XP</Badge>
      </div>
      {reward.description && <p className="qc-item-desc">{reward.description}</p>}
      <div className="qc-item-meta">
        {reward.category && <Badge tone="neutral">{reward.category}</Badge>}
        <Badge tone={claimed ? 'success' : short ? 'warning' : 'primary'}>{claimed ? 'Claimed' : short ? 'Not enough XP' : 'Available'}</Badge>
      </div>
      {short && !claimed && <p className="qc-note">You need {reward.xp_cost} XP and have {balance}.</p>}
      {reward.claimed_date && <div className="qc-item-due">Claimed {reward.claimed_date}</div>}
      <div className="qc-item-foot">
        {claimed ? <span className="qc-muted">Claimed</span> : (
          <Button variant="primary" size="sm" disabled={short} loading={claim.isPending} onClick={() => void doClaim()} aria-describedby={`reward-${reward.id}-title`}>Claim</Button>
        )}
        {!claimed && (
          <div className="qc-item-foot-end">
            <Button variant="ghost" size="sm" aria-label={`Edit reward: ${reward.title}`} onClick={() => onEdit(reward)}>Edit</Button>
            <Button variant="ghost" size="sm" aria-label={`Delete reward: ${reward.title}`} disabled={del.isPending} onClick={() => void remove()}>Delete</Button>
          </div>
        )}
      </div>
    </li>
  );
};
