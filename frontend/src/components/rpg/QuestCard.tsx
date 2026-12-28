import { Badge, Button, useConfirm } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints, kbCaptureXpApi } from '../../services/api';
import type { Quest } from '../../services/api';
import { XP_KEYS, priorityTone, statusTone } from '../questcentre/qcData';
import '../questcentre/quest-centre.css';

interface Props {
  quest: Quest;
  today: string;
  onEdit: (q: Quest) => void;
}

/** One quest: status and priority in words, Complete (XP comes from the server), Edit, Delete with confirmation. */
export const QuestCard = ({ quest, today, onEdit }: Props) => {
  const confirm = useConfirm();
  const done = quest.status === 'Completed';
  const overdue = !done && quest.due_date != null && quest.due_date < today;

  const complete = useMutation(
    async () => {
      const q = await endpoints.quests.complete(quest.id);
      // best-effort: also feed the Second Brain XP tracker (defect #79); the quest is already complete.
      kbCaptureXpApi.award(q.xp_reward).catch(() => {});
      return q;
    },
    { invalidate: [...XP_KEYS], success: (q) => `Quest complete: +${q.xp_reward} XP`, error: "Couldn't complete the quest" },
  );
  const del = useMutation(() => endpoints.quests.delete(quest.id), { invalidate: [['quests'], ['quest-centre']], success: 'Quest deleted', error: "Couldn't delete the quest" });
  const remove = async () => {
    const ok = await confirm({ title: `Delete “${quest.title}”?`, message: 'This permanently removes the quest. It cannot be undone.', confirmLabel: 'Delete', tone: 'danger' });
    if (ok) await del.mutate();
  };

  return (
    <li className={`qc-card qc-item${done ? ' is-done' : ''}`}>
      <div className="qc-item-head">
        <h3 className="qc-item-title">{quest.title}</h3>
        <Badge tone="info">+{quest.xp_reward} XP</Badge>
      </div>
      {quest.description && <p className="qc-item-desc">{quest.description}</p>}
      <div className="qc-item-meta">
        <Badge tone={statusTone(quest.status)}>{quest.status}</Badge>
        <Badge tone={priorityTone(quest.priority)}>{quest.priority} priority</Badge>
        {quest.category && <Badge tone="neutral">{quest.category}</Badge>}
        {overdue && <Badge tone="danger">Overdue</Badge>}
      </div>
      <div className="qc-item-due">
        {quest.due_date ? `Due ${quest.due_date}` : 'No due date'}
        {quest.time_estimate ? ` · ${quest.time_estimate} min` : ''}
      </div>
      <div className="qc-item-foot">
        {done ? <span className="qc-muted">Completed</span> : (
          <Button variant="primary" size="sm" loading={complete.isPending} onClick={() => void complete.mutate()} aria-label={`Complete quest: ${quest.title}`}>Complete</Button>
        )}
        <div className="qc-item-foot-end">
          <Button variant="ghost" size="sm" aria-label={`Edit quest: ${quest.title}`} onClick={() => onEdit(quest)}>Edit</Button>
          <Button variant="ghost" size="sm" aria-label={`Delete quest: ${quest.title}`} disabled={del.isPending} onClick={() => void remove()}>Delete</Button>
        </div>
      </div>
    </li>
  );
};
