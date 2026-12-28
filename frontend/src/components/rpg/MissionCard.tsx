import { useState } from 'react';
import { Badge, Button, Checkbox, Field, Input, useConfirm } from '../../design/ui';
import { useRequest } from '../../data/useRequest';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import type { Mission } from '../../services/api';
import { QcProgress } from '../shared/widgets/Progress';
import { XP_KEYS, priorityTone, statusTone } from '../questcentre/qcData';
import '../questcentre/quest-centre.css';

interface Props {
  mission: Mission;
  today: string;
  onEdit: (m: Mission) => void;
}

/** Subtasks and vault suggestions load only when the card is opened (no request per card on page load). */
const Subtasks = ({ missionId }: { missionId: number }) => {
  const tasks = useRequest(['mission-tasks', missionId], () => endpoints.missions.listTasks(missionId));
  const suggestions = useRequest(['mission-vault-tasks', missionId], () => endpoints.missions.vaultTasks(missionId));
  const confirm = useConfirm();
  const [title, setTitle] = useState('');
  const keys = [['mission-tasks', missionId]];

  const add = useMutation((t: string) => endpoints.missions.createTask(missionId, { title: t, sort_order: tasks.data?.length ?? 0 }), { invalidate: keys, error: "Couldn't add the subtask" });
  const toggle = useMutation(({ id, completed }: { id: number; completed: boolean }) => endpoints.missions.updateTask(id, { completed }), { invalidate: keys, error: "Couldn't update the subtask" });
  const del = useMutation((id: number) => endpoints.missions.deleteTask(id), { invalidate: keys, success: 'Subtask deleted', error: "Couldn't delete the subtask" });

  const submit = async () => {
    const t = title.trim();
    if (!t || add.isPending) return;
    const res = await add.mutate(t);
    if (res.ok) setTitle('');
  };
  const list = tasks.data ?? [];
  const doneN = list.filter((t) => t.completed).length;
  const suggested = suggestions.data?.suggestions.filter((s) => !list.some((t) => t.title === s.title)) ?? [];

  return (
    <div className="qc-subtasks">
      {tasks.status === 'error' ? (
        <p className="qc-note is-error" role="alert">Couldn&apos;t load subtasks. <button type="button" className="app-link-button" onClick={tasks.reload}>Retry</button></p>
      ) : tasks.status === 'loading' ? (
        <p className="qc-note" aria-busy="true">Loading subtasks…</p>
      ) : (
        <>
          {list.length > 0 && <QcProgress value={doneN} max={list.length} label="Subtasks" showLabel={false} tone="success" valueText={`${doneN}/${list.length}`} />}
          <ul className="qc-subtask-list">
            {list.map((t) => (
              <li key={t.id} className={`qc-subtask${t.completed ? ' is-done' : ''}`}>
                <Checkbox label={t.title} checked={t.completed} aria-label={`Mark subtask complete: ${t.title}`} onChange={() => void toggle.mutate({ id: t.id, completed: !t.completed })} />
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Delete subtask: ${t.title}`}
                  onClick={async () => { if (await confirm({ title: 'Delete this subtask?', message: t.title, confirmLabel: 'Delete', tone: 'danger' })) await del.mutate(t.id); }}
                >
                  Delete
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      <form className="qc-subtask-add" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="New subtask title" hideLabel><Input placeholder="Add a subtask" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Button type="submit" variant="secondary" size="sm" disabled={!title.trim()} loading={add.isPending}>Add</Button>
      </form>
      {suggested.length > 0 && (
        <div className="qc-suggest">
          <span className="qc-muted">Suggested from your vault</span>
          {suggested.map((s) => (
            <div key={`${s.document_id}-${s.title}`} className="qc-suggest-item" title={s.document_title ? `From: ${s.document_title}` : undefined}>
              <span>{s.title}</span>
              <Button variant="ghost" size="sm" aria-label={`Add suggested subtask: ${s.title}`} onClick={() => void add.mutate(s.title)}>Add</Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const MissionCard = ({ mission, today, onEdit }: Props) => {
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const done = mission.status === 'Completed';
  const overdue = !done && mission.due_date != null && mission.due_date < today;

  const complete = useMutation(() => endpoints.missions.complete(mission.id), {
    invalidate: [...XP_KEYS], success: (m) => `Mission complete: +${m.xp_reward} XP`, error: "Couldn't complete the mission",
  });
  const del = useMutation(() => endpoints.missions.delete(mission.id), { invalidate: [['missions'], ['quest-centre']], success: 'Mission deleted', error: "Couldn't delete the mission" });
  const remove = async () => {
    if (await confirm({ title: `Delete “${mission.title}”?`, message: 'This permanently removes the mission and its subtasks. It cannot be undone.', confirmLabel: 'Delete', tone: 'danger' })) await del.mutate();
  };

  return (
    <li className={`qc-card qc-item${done ? ' is-done' : ''}`}>
      <div className="qc-item-head">
        <h3 className="qc-item-title">{mission.title}</h3>
        <Badge tone="info">+{mission.xp_reward} XP</Badge>
      </div>
      {mission.description && <p className="qc-item-desc">{mission.description}</p>}
      <div className="qc-item-meta">
        <Badge tone={statusTone(mission.status)}>{mission.status}</Badge>
        <Badge tone={priorityTone(mission.priority)}>{mission.priority} priority</Badge>
        {mission.mission_type && <Badge tone="neutral">{mission.mission_type}</Badge>}
        {mission.linked_quests && <Badge tone="info">Linked quests</Badge>}
        {overdue && <Badge tone="danger">Overdue</Badge>}
      </div>
      <div className="qc-item-due">{mission.due_date ? `Due ${mission.due_date}` : 'No deadline'}</div>
      <div>
        <Button variant="ghost" size="sm" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} subtasks for ${mission.title}`} onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide subtasks' : 'Subtasks'}
        </Button>
      </div>
      {open && <Subtasks missionId={mission.id} />}
      <div className="qc-item-foot">
        {done ? <span className="qc-muted">Completed</span> : (
          <Button variant="primary" size="sm" loading={complete.isPending} onClick={() => void complete.mutate()} aria-label={`Complete mission: ${mission.title}`}>Complete</Button>
        )}
        <div className="qc-item-foot-end">
          <Button variant="ghost" size="sm" aria-label={`Edit mission: ${mission.title}`} onClick={() => onEdit(mission)}>Edit</Button>
          <Button variant="ghost" size="sm" aria-label={`Delete mission: ${mission.title}`} disabled={del.isPending} onClick={() => void remove()}>Delete</Button>
        </div>
      </div>
    </li>
  );
};
