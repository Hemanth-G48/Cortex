import { Badge, StatCard } from '../../design/ui';
import type { BookInsights } from '../../services/api';

const MAX_AUTHORS = 8;

interface ReadingInsightsProps {
  insights: BookInsights;
}

/** Shelf totals and the authors you read most. Numbers come straight from `GET /books/insights`. */
export const ReadingInsights = ({ insights }: ReadingInsightsProps) => {
  const authors = Object.entries(insights.per_author).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const shown = authors.slice(0, MAX_AUTHORS);
  return (
    <section className="rd-insights" aria-label="Reading insights">
      <div className="rd-stats">
        <StatCard label="Books" value={insights.total} />
        <StatCard label="Reading" value={insights.reading} />
        <StatCard label="Finished" value={insights.finished} />
        <StatCard label="Want to read" value={insights.want} />
        <StatCard label="Completion" value={`${insights.completion_pct}%`} hint="of your books are finished" />
      </div>
      {shown.length > 0 && (
        <div className="rd-authors">
          <span className="rd-authors-label" id="rd-authors-label">By author</span>
          <ul className="rd-authors-list" aria-labelledby="rd-authors-label">
            {shown.map(([name, count]) => (
              <li key={name}><Badge icon={false}>{`${name} · ${count}`}</Badge></li>
            ))}
            {authors.length > shown.length && <li className="rd-note">+{authors.length - shown.length} more</li>}
          </ul>
        </div>
      )}
    </section>
  );
};
