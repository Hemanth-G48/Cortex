import type { ProgressReport } from '../../services/api';
import { QcProgress } from './Progress';
import './quest-centre.css';

interface Props {
  progress: ProgressReport | null;
}

const BARS: { key: keyof ProgressReport; label: string }[] = [
  { key: 'year', label: 'Year' },
  { key: 'month', label: 'Month' },
  { key: 'week', label: 'Week' },
  { key: 'day', label: 'Day' },
];

/** Year / Month / Week / Day progress from /quest-centre/progress. Renders its own card and title. */
export const ProgressBarsQC = ({ progress }: Props) => (
  <section className="qc-card" aria-label="Progress">
    <h2 className="qc-card-title">Progress</h2>
    <div className="qc-bars">
      {BARS.map(({ key, label }) => (
        <QcProgress key={key} value={progress ? progress[key] : 0} label={label} />
      ))}
    </div>
  </section>
);
