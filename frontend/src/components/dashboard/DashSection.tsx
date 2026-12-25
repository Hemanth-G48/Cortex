import { useId, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router-dom';

/** D-P7-02: three items per section. Default applied by the orchestrator, owner not yet decided. */
export const MAX_ITEMS = 3;

export type DashTone = 'danger' | 'warn' | 'muted';

export const toneStyle: Record<DashTone, CSSProperties> = {
  danger: { background: 'var(--danger-muted, rgba(255,77,106,0.12))', color: 'var(--danger)' },
  warn: { background: 'var(--warning-muted, rgba(255,214,160,0.12))', color: 'var(--warning)' },
  muted: { background: 'var(--bg-hover)', color: 'var(--text-secondary)' },
};

export interface DashItem {
  key: string;
  title: string;
  /** Row target. Without it the row is plain text. */
  to?: string;
  /** Short chip on the right, e.g. "due today". */
  chip?: { label: string; tone: DashTone };
  /** Control before the title, e.g. a completion checkbox. */
  leading?: ReactNode;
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
    <section className="page-section" aria-labelledby={headId}>
      <div className="dash-sec-head">
        <h2 id={headId}>{title}</h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
          {controls}
          <Link className="btn btn-ghost btn-sm" to={viewAll.to}>
            {viewAll.label}{more > 0 ? ` (+${more})` : ''} →
          </Link>
        </div>
      </div>
      <div className="card">
        {loading ? (
          <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: 0 }} role="status">Loading…</p>
        ) : error ? (
          <div role="alert">
            <p style={{ fontSize: '0.78rem', color: 'var(--danger)', margin: '0 0 0.5rem' }}>⚠ {error}</p>
            {onRetry && <button type="button" className="btn btn-primary btn-sm" onClick={onRetry}>Retry</button>}
          </div>
        ) : (
          <>
            {summary && <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', marginBottom: '0.4rem' }}>{summary}</div>}
            {shown.length === 0 ? (
              <p style={{ fontSize: '0.78rem', color: 'var(--text-muted)', margin: 0 }}>{emptyText}</p>
            ) : (
              shown.map((it) => (
                <div className="dash-row" key={it.key}>
                  {it.leading}
                  {it.to ? (
                    <Link className="dash-row-title" to={it.to}>{it.title}</Link>
                  ) : (
                    <span className="dash-row-title">{it.title}</span>
                  )}
                  {it.chip && <span className="dash-chip" style={toneStyle[it.chip.tone]}>{it.chip.label}</span>}
                </div>
              ))
            )}
            {notice && (
              <p style={{ fontSize: '0.72rem', color: 'var(--text-muted)', margin: '0.4rem 0 0' }}>
                {notice.text}{' '}
                <button type="button" className="btn btn-ghost btn-sm" onClick={notice.onRetry}>Retry</button>
              </p>
            )}
          </>
        )}
      </div>
    </section>
  );
};
