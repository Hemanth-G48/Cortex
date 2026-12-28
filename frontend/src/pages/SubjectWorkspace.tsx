import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Page } from '../app/Page';
import { PageState } from '../app/PageState';
import { useDocumentTitle } from '../app/useRouteMeta';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Breadcrumb, Button, EmptyState, Skeleton, TabPanel, Tabs } from '../design/ui';
import { endpoints } from '../services/api';
import type { SubjectProfile } from '../services/api';
import { ProfileStatusBadge } from '../components/subject/ProfileStatusBadge';
import { OverviewTab } from '../components/subject/OverviewTab';
import { TopicsTab } from '../components/subject/TopicsTab';
import { DependenciesTab } from '../components/subject/DependenciesTab';
import { RoadmapTab } from '../components/subject/RoadmapTab';
import '../components/curriculum/curriculum.css';

const SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'topics', label: 'Topics' },
  { id: 'dependencies', label: 'Dependencies' },
  { id: 'roadmap', label: 'Roadmap' },
] as const;
type Section = (typeof SECTIONS)[number]['id'];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const linkBtn = (to: string, label: string, primary = false) => (
  <Link className={`ds-btn ds-btn-${primary ? 'primary' : 'secondary'} ds-btn-md`} to={to}><span className="ds-btn-label">{label}</span></Link>
);

/** Syllabus-profile workspace at /subjects/profiles/:id: topics, dependency graph, roadmap, difficulty and outcomes. */
export const SubjectWorkspace = () => {
  const { id } = useParams<{ id: string }>();
  const profileId = Number(id);
  const [params, setParams] = useSearchParams();
  const requested = params.get('section');
  const section: Section = SECTIONS.some((s) => s.id === requested) ? (requested as Section) : 'overview';
  const profile = useRequest<SubjectProfile>(['subjects', 'profile', profileId], () => endpoints.subjects.get(profileId), { enabled: Number.isFinite(profileId) });
  const p = profile.data;
  const title = p?.parsed?.title ?? 'Subject workspace';
  useDocumentTitle(p?.parsed?.title);

  const confirm = useMutation(() => endpoints.subjects.confirm(profileId, {}), {
    invalidate: [['subjects']],
    success: 'Subject confirmed. Topics, dependencies and the roadmap are now unlocked',
    error: "Couldn't confirm the subject",
  });
  const reject = useMutation(() => endpoints.subjects.reject(profileId), {
    invalidate: [['subjects']],
    success: 'Proposal rejected. Nothing was added to your curriculum',
    error: "Couldn't reject the proposal",
  });

  const breadcrumb = <Breadcrumb items={[{ label: 'Subjects', to: '/subjects' }, { label: p?.parsed?.title ?? `Profile ${id}` }]} />;
  const actions = linkBtn('/subjects', 'All subjects');

  if (!Number.isFinite(profileId) || (profile.status === 'error' && profile.error?.status === 404)) {
    return (
      <Page title="Subject workspace" breadcrumb={breadcrumb} actions={actions}>
        <EmptyState
          title="Subject not found"
          description="This profile may have been removed."
          action={linkBtn('/subjects', 'Back to subjects', true)}
        />
      </Page>
    );
  }

  return (
    <Page title={title} breadcrumb={breadcrumb} actions={actions}>
      <div className="sj">
        <PageState request={profile} what="this subject profile" skeleton={<Skeleton height="10rem" />} isEmpty={() => false}>
          {(sub) => (
            <>
              <div className="sj-meta">
                <ProfileStatusBadge status={sub.status} />
                {sub.semester && <Badge icon={false} variant="outline">{sub.semester}</Badge>}
                {sub.parsed?.credits != null && <span className="sj-meta-item">{plural(sub.parsed.credits, 'credit')}</span>}
                <span className="sj-meta-item">{plural(sub.parsed?.units.length ?? 0, 'unit')}</span>
                <span className="sj-meta-item">{plural(sub.topics_count, 'topic')}</span>
              </div>
              {sub.parsed?.grading && <p className="sj-profile-grading">{sub.parsed.grading}</p>}

              {sub.status === 'confirmed' ? (
                <Tabs
                  items={SECTIONS.map((s) => ({ id: s.id, label: s.label }))}
                  value={section}
                  onChange={(s) => setParams((prev) => { const n = new URLSearchParams(prev); if (s === 'overview') n.delete('section'); else n.set('section', s); return n; }, { replace: true })}
                  label="Subject workspace sections"
                >
                  <TabPanel id="overview"><OverviewTab profile={sub} /></TabPanel>
                  <TabPanel id="topics"><TopicsTab profile={sub} /></TabPanel>
                  <TabPanel id="dependencies"><DependenciesTab profile={sub} /></TabPanel>
                  <TabPanel id="roadmap"><RoadmapTab profile={sub} /></TabPanel>
                </Tabs>
              ) : sub.status === 'rejected' ? (
                <EmptyState
                  title="This proposal was rejected"
                  description="Nothing from it was added to your curriculum."
                  action={linkBtn('/subjects?tab=import', 'Import another syllabus', true)}
                />
              ) : (
                <EmptyState
                  title="This subject is still a proposal"
                  description="Confirm it to create the curriculum rows and unlock topics, dependencies and roadmaps."
                  action={
                    <div className="sj-row">
                      <Button variant="primary" loading={confirm.isPending} disabled={reject.isPending} onClick={() => void confirm.mutate(undefined)}>Confirm and create subject</Button>
                      <Button loading={reject.isPending} disabled={confirm.isPending} onClick={() => void reject.mutate(undefined)}>Reject</Button>
                    </div>
                  }
                />
              )}
            </>
          )}
        </PageState>
      </div>
    </Page>
  );
};

export default SubjectWorkspace;
