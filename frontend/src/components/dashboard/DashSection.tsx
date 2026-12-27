import { Fragment, useId, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, Skeleton } from '../../design/ui';
import { MAX_ITEMS, badgeTone, type DashTone } from './dashUtils';
import './dash.css';

export interface DashItem {
  key: string;
  title: string;
  /** Row target. Without it the row is plain text. */
  to?: string;
  /** Short badge on the right, e.g. "due today". The text carries the status. */
  chip?: { label: string; tone: DashTone };
  /** Control before the title, e.g. a completion checkbox. */
  leading?: ReactNode;
  /** One quiet line under the row, e.g. the state label and reason (same as My Day's items). */
  detail?: ReactNode;
}

interface DashSectionProps {
  title: string;
  viewAll: { to: string; label: string };
  items: DashItem[];
  /** Text for a section that loaded and has nothing to show. */
  emptyText: string;
  loading?: boolean;
  /** Set when the section's own request failed: shown instead of the items and the empty text. */
  error?: string | null;
  onRetry?: () => void;
  /** One quiet line above the items (counts, progress). */
  summary?: ReactNode;
  /** A part of the section failed but other data is shown. */
  notice?: { text: string; onRetry: () => void } | null;
  /** Layout controls (hide, move). */
  controls?: ReactNode;
}

export const DashSection = ({
  title, viewAll, items, emptyText, loading, error, onRetry, summary, notice, controls,
}: DashSectionProps) => {
  const headId = useId();
  const shown = items.slice(0, MAX_ITEMS);
  const more = items.length - shown.length;

  return (
    <section className="md-card" aria-labelledby={headId}>
      <div className="md-card-head">
        <h2 id={headId} className="md-card-title">{title}</h2>
        <div className="md-card-tools">
          {controls && <span className="md-card-controls">{controls}</span>}
          <Link className="ds-btn ds-btn-ghost ds-btn-sm" to={viewAll.to}>
            {viewAll.label}{more > 0 ? ` (+${more})` : ''} →
          </Link>
        </div>
      </div>
      {loading ? (
        <div role="status" aria-busy="true">
          <span className="ds-sr-only">Loading…</span>
          <Skeleton height="0.75rem" />
          <div className="md-label" />
          <Skeleton height="0.75rem" width="65%" />
        </div>
      ) : error ? (
        <div role="alert" className="md-inline-status is-error">
          {error}
          {onRetry && <Button size="sm" variant="secondary" onClick={onRetry}>Retry</Button>}
        </div>
      ) : (
        <>
          {summary && <div className="md-meta">{summary}</div>}
          {shown.length === 0 ? (
            <p className="md-empty">{emptyText}</p>
          ) : (
            <ul className="md-list">
              {shown.map((it) => (
                <Fragment key={it.key}>
                  <li className="md-row">
                    {it.leading && <span className="md-lead">{it.leading}</span>}
                    {it.to ? (
                      <Link className="md-row-main" to={it.to}>{it.title}</Link>
                    ) : (
                      <span className="md-row-main">{it.title}</span>
                    )}
                    {it.chip && <Badge tone={badgeTone[it.chip.tone]}>{it.chip.label}</Badge>}
                  </li>
                  {it.detail && <li className="md-row-detail">{it.detail}</li>}
                </Fragment>
              ))}
            </ul>
          )}
          {notice && (
            <p className="md-note">
              {notice.text}{' '}
              <Button size="sm" variant="ghost" onClick={notice.onRetry}>Retry</Button>
            </p>
          )}
        </>
      )}
    </section>
  );
};
