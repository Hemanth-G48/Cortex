import { Link } from 'react-router-dom';
import { Badge } from '../../design/ui';
import type { PriorityWindow as PriorityWindowData } from '../../services/api';
import './quest-centre.css';

interface Props {
  priority: PriorityWindowData | null;
}

const FOLDERS: { key: keyof PriorityWindowData; label: string }[] = [
  { key: 'High', label: 'High' },
  { key: 'Medium', label: 'Medium' },
  { key: 'Low', label: 'Low' },
];

/** High / Medium / Low lists of quests and tasks, each linking to where it lives. */
export const PriorityWindow = ({ priority }: Props) => (
  <section className="qc-card" aria-label="Priority window">
    <h2 className="qc-card-title">Priority window</h2>
    <div className="qc-priority">
      {FOLDERS.map(({ key, label }) => {
        const items = priority?.[key] ?? [];
        return (
          <div key={key} className="qc-priority-col">
            <div className="qc-priority-head">
              <span>{label}</span>
              <Badge tone={key === 'High' ? 'danger' : key === 'Medium' ? 'warning' : 'neutral'}>{items.length}</Badge>
            </div>
            {items.length === 0 ? (
              <p className="qc-note">Nothing {key.toLowerCase()}.</p>
            ) : (
              <ul className="qc-priority-list">
                {items.map((it) => (
                  <li key={`${it.kind}-${it.id}`} className="qc-priority-item">
                    <Link to={it.kind === 'quest' ? '/quest-centre?tab=quests' : '/tasks'} title={it.title}>{it.title}</Link>
                    <span className="qc-priority-meta">
                      <Badge tone="neutral">{it.kind}</Badge>
                      {it.time_estimate != null && <span>~{it.time_estimate}m</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })}
    </div>
  </section>
);
