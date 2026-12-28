import { SectionHeader } from '../../design/ui';
import type { PersonalRecord } from '../../services/api';
import type { VaultNote } from '../../hooks/useFitnessHubData';

interface Props {
  records: PersonalRecord[];
  /** Vault notes mentioning PRs/lifts (defect #86). */
  vaultNotes?: VaultNote[];
}

/**
 * Extraction for PR auto-suggestions: pull a weight + optional reps out of a
 * note snippet, e.g. "bench 82.5 kg x 5" → { weight: 82.5, unit: 'kg', reps: 5 }.
 */
const PR_PATTERN = /(\d+(?:\.\d+)?)\s*(kg|kgs|lb|lbs)\b(?:\s*(?:x|×|\*)\s*(\d+))?/i;

export interface PrSuggestion {
  document_id: number;
  title: string;
  snippet: string;
  weight: number;
  unit: string;
  reps: number | null;
}

const extractPrSuggestion = (note: VaultNote): PrSuggestion | null => {
  const text = `${note.title} ${note.snippet}`;
  const m = PR_PATTERN.exec(text);
  if (!m) return null;
  return {
    document_id: note.document_id,
    title: note.title,
    snippet: note.snippet,
    weight: Number(m[1]),
    unit: m[2].toLowerCase(),
    reps: m[3] ? Number(m[3]) : null,
  };
};

/** Sidebar PR tracker: current / target weight per lift, with the vault cross-checked for lifts not on file yet. */
export const FhPRTracker = ({ records, vaultNotes = [] }: Props) => {
  // Defect #86: cross-check the vault for PR mentions we don't have on file yet.
  const knownWeights = new Set(records.map((r) => r.current_weight));
  const suggestions = vaultNotes
    .map(extractPrSuggestion)
    .filter((s): s is PrSuggestion => s !== null)
    .filter((s) => !knownWeights.has(s.weight))
    .slice(0, 3);
  return (
    <section className="fh-card" aria-label="Personal records" id="pr">
      <SectionHeader title="PR tracker" level={3} />
      {records.length === 0 && suggestions.length === 0 ? (
        <p className="fh-muted">No personal records yet.</p>
      ) : (
        <ul className="fh-pr-list">
          {records.map((r) => (
            <li key={r.id} className="fh-pr-row">
              <div className="fh-pr-head">
                <span className="fh-pr-name">{r.exercise_name}</span>
                <span className="fh-pr-val ds-tabular">{r.current_weight}/{r.target_weight} {r.unit}</span>
              </div>
              <progress className="fh-progress" max={100} value={r.percent ?? 0} aria-label={`${r.exercise_name} progress`} />
            </li>
          ))}
          {suggestions.length > 0 && (
            <li className="fh-muted" title={suggestions[0].snippet}>
              Suggested from your vault: {suggestions[0].weight} {suggestions[0].unit}{suggestions[0].reps ? ` × ${suggestions[0].reps}` : ''}
            </li>
          )}
        </ul>
      )}
    </section>
  );
};
