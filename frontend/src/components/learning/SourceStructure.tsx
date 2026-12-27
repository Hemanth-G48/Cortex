import { useState, type CSSProperties, type ReactNode } from 'react';
import { Badge, Button } from '../../design/ui';
import { ChevronDown, ChevronRight, RefreshCw } from '../../design/icons';
import type { LearningCrawlReport, LearningPlanDetail, LearningSourcePath, LearningSourceResource } from '../../services/api';
import { AUTH_HINT, CRAWL_STATUS, GATED_HINT } from './helpers';

export const CrawlBadge = ({ status }: { status?: string | null }) => {
  const s = CRAWL_STATUS[status ?? ''] ?? CRAWL_STATUS.discovered;
  return (
    <span title={status === 'auth_required' ? AUTH_HINT : undefined}>
      <Badge tone={s.tone}>{s.label}</Badge>
    </span>
  );
};

const Report = ({ report }: { report: LearningCrawlReport }) => (
  <p className="lp-report">
    <span><strong>{report.paths_discovered}</strong> path(s) discovered</span>
    <span><strong>{report.paths_crawled}</strong> crawled</span>
    {report.paths_failed > 0 && <span className="is-bad"><strong>{report.paths_failed}</strong> failed</span>}
    <span><strong>{report.resources_extracted}</strong> resource(s) extracted</span>
    {report.resources_with_url > 0 && <span><strong>{report.resources_with_url}</strong> with public URL</span>}
    {report.resources_verified > 0 && <span className="is-good"><strong>{report.resources_verified}</strong> verified</span>}
    {report.resources_failed > 0 && <span className="is-bad"><strong>{report.resources_failed}</strong> unreachable/sign-in</span>}
  </p>
);

const ResourceRow = ({ r }: { r: LearningSourceResource }) => (
  <li className="lp-resource">
    <Badge tone="neutral" variant="outline" icon={false}>{r.resource_type === 'lab' ? 'Lab' : 'Reading'}</Badge>
    <span className="lp-resource-title">
      {r.url ? <a href={r.url} target="_blank" rel="noreferrer" title={r.url}>{r.title}</a> : <span title={r.crawl_status === 'discovered' ? GATED_HINT : undefined}>{r.title}</span>}
    </span>
    {r.section && <span className="lp-resource-meta">{r.section}</span>}
    {r.difficulty && <span className="lp-resource-meta">{r.difficulty}</span>}
    <CrawlBadge status={r.crawl_status} />
  </li>
);

const PathCard = ({ path, plan }: { path: LearningSourcePath; plan: LearningPlanDetail }) => {
  const [open, setOpen] = useState(false);
  const progress = plan.path_progress.find((p) => p.path_id === path.id);
  const resources = path.resources ?? [];
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="lp-path">
      <button type="button" className="lp-path-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Chevron size={16} className="lp-path-chevron" aria-hidden="true" />
        <span className="lp-path-title">{path.title}</span>
        {path.difficulty && <Badge tone="info" icon={false}>{path.difficulty}</Badge>}
        <Badge tone="primary" icon={false}>{resources.length}{path.resource_total ? `/${path.resource_total}` : ''} resources</Badge>
        <CrawlBadge status={path.crawl_status} />
      </button>
      {open && (
        <div className="lp-path-body">
          {path.description && <p className="lp-small">{path.description}</p>}
          {path.source_url && <a className="lp-link lp-small" href={path.source_url} target="_blank" rel="noreferrer">View path on {path.platform || 'the platform'}</a>}
          {path.error && <p className="lp-error">{path.error}</p>}
          {progress && progress.total_tasks > 0 && (
            <div>
              <div className="lp-progress-line"><span>Path progress</span><span>{progress.done_tasks}/{progress.total_tasks} · {progress.progress_percent}%</span></div>
              <div className="lp-bar is-thin" role="presentation"><span style={{ '--lp-w': `${progress.progress_percent}%` } as CSSProperties} /></div>
            </div>
          )}
          {resources.length === 0 ? <p className="lp-empty">No resources extracted from this path page.</p> : <ul className="lp-resources">{resources.map((r) => <ResourceRow key={r.id} r={r} />)}</ul>}
        </div>
      )}
    </div>
  );
};

interface Props {
  plan: LearningPlanDetail;
  busy: boolean;
  building: boolean;
  resyncing: boolean;
  onBuild: () => void;
  onResync: () => void;
  /** The PortSwigger sign-in strip (rendered by the container: it owns the session data). */
  session: ReactNode;
}

/** Layer 1: exactly what exists on the external platform. Never modified by AI. */
export const SourceStructure = ({ plan, busy, building, resyncing, onBuild, onResync, session }: Props) => (
  <section className="lp-card" aria-labelledby="lp-source-title">
    <div className="lp-card-head">
      <h2 id="lp-source-title" className="lp-card-title">Source Structure</h2>
      <Badge tone="info" icon={false}>{plan.source?.report?.platform || 'platform'}</Badge>
      <span className="lp-grow" />
      {plan.status === 'discovered' && <Button size="sm" variant="primary" loading={building} disabled={busy && !building} onClick={onBuild}>{building ? 'Building…' : 'Build personalized roadmap'}</Button>}
      {plan.status === 'generated' && <Button size="sm" leadingIcon={<RefreshCw size={14} />} loading={building} disabled={busy && !building} onClick={onBuild}>{building ? 'Rebuilding…' : 'Rebuild roadmap'}</Button>}
      <Button size="sm" variant="ghost" loading={resyncing} disabled={busy && !resyncing} onClick={onResync} title="Re-crawl the source URL(s): adds new paths the site gained, flags removed ones. Your roadmap is never touched.">
        {resyncing ? 'Re-crawling…' : 'Re-sync source'}
      </Button>
    </div>
    <p className="lp-card-sub">Layer 1: exactly what exists on the external platform. Never modified by AI.</p>
    <p className="lp-card-sub">
      Only resources fetched from the site are labeled <strong>CRAWLED</strong>. The rest say what happened: <strong>DISCOVERED</strong>, <strong>SIGN-IN REQUIRED</strong>, <strong>HTTP ERROR</strong>.
    </p>
    {plan.source?.report && <Report report={plan.source.report} />}
    {session}
    {(plan.source?.paths ?? []).length === 0 ? (
      <p className="lp-empty">No learning paths were discovered for this plan's sources.</p>
    ) : (
      <div className="lp-paths">{(plan.source?.paths ?? []).map((p) => <PathCard key={p.id} path={p} plan={plan} />)}</div>
    )}
  </section>
);
