import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { errorText } from '../data/errors';
import { Badge, Button, SectionHeader, Skeleton, useConfirm, useToast } from '../design/ui';
import { Plus } from '../design/icons';
import { GeneratePlanDialog, type GenerateValues } from '../components/studyplans/GeneratePlanDialog';
import { PlanEditor } from '../components/studyplans/PlanEditor';
import { PlanWeeks } from '../components/studyplans/PlanView';
import { draftWeeks, examCountdown, isDirty, plural, toDraft, type Draft } from '../components/studyplans/helpers';
import { endpoints } from '../services/api';
import type { StudyPlan, StudyPlanWeek } from '../services/api';
import '../components/studyplans/studyplans.css';

const LIST_KEY = ['study-plans', 'list'] as const;

interface Sample { subject: string; weeks: StudyPlanWeek[] }
type Generated = { kind: 'saved'; plan: StudyPlan } | { kind: 'sample'; sample: Sample };

/**
 * The focus board's top recommendation, as a subject name (advisory: a failure here changes nothing
 * on screen, the plan list still renders). Matched to a saved plan by name below.
 */
const fetchRecommendedSubject = async (): Promise<string | null> => {
  const board = await endpoints.kb.focus.board();
  const top = board.recommendations[0];
  if (!top) return null;
  const mastery = await endpoints.kb.mastery({ subject: top.subject_id });
  return mastery.subject_name?.trim().toLowerCase() || null;
};

/** Study plans panel (header-less: the hub's Page owns the h1). */
export const StudyPlans = () => {
  const { toast } = useToast();
  const confirm = useConfirm();

  const plans = useRequest<StudyPlan[]>(LIST_KEY, () => endpoints.studyPlans.list());
  const health = useRequest(['ai', 'health'], () => endpoints.ai.health(), { staleTime: 30_000 });
  const recommended = useRequest<string | null>(['study-plans', 'recommended'], fetchRecommendedSubject);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [subjectError, setSubjectError] = useState<string | undefined>();
  const [generating, setGenerating] = useState(false);
  const [sample, setSample] = useState<Sample | null>(null);

  const aiOnline = !!(health.data?.available && health.data.model);
  const aiChecking = health.status === 'loading';

  const list = plans.data ?? [];
  const recommendedPlan = recommended.data
    ? list.find((p) => p.subject.trim().toLowerCase() === recommended.data || p.subject.trim().toLowerCase().includes(recommended.data as string))
    : undefined;
  const active = list.find((p) => p.id === selectedId) ?? recommendedPlan ?? list[0] ?? null;
  const dirty = !!(draft && active && isDirty(draft, active));

  // A draft that would be lost on reload or tab close. (Switching plans asks through ConfirmDialog below;
  // switching hub tabs cannot be intercepted with BrowserRouter: see CR-E4-1.)
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const generate = useMutation(
    async ({ subject, examDate }: GenerateValues): Promise<Generated> => {
      const res = await endpoints.ai.studyPlan(subject, examDate || undefined);
      const plan = res.plan;
      // Offline output is a sample: preview only, never saved as a real plan (D-P7-10).
      if (!aiOnline) return { kind: 'sample', sample: { subject: plan.subject, weeks: plan.weeks } };
      const saved = await endpoints.studyPlans.create({ subject: plan.subject, exam_date: plan.exam_date, weeks: plan.weeks });
      return { kind: 'saved', plan: saved };
    },
    {
      invalidate: [LIST_KEY],
      success: (r) => (r.kind === 'saved' ? `Created the plan “${r.plan.subject}”` : 'Sample generated. It is a preview and was not saved.'),
      error: "Couldn't generate the plan",
    },
  );

  const save = useMutation(
    (v: { id: number; draft: Draft }) =>
      endpoints.studyPlans.update(v.id, { subject: v.draft.subject.trim(), exam_date: v.draft.examDate || null, weeks: draftWeeks(v.draft) }),
    { success: (p) => `Saved “${p.subject}”`, error: "Couldn't save the plan" },
  );

  const remove = useMutation((p: StudyPlan) => endpoints.studyPlans.delete(p.id), {
    invalidate: [LIST_KEY],
    success: (_r, p) => `Deleted “${p.subject}”`,
    error: "Couldn't delete the plan",
    // The server has no restore: Undo re-creates the plan (new id, same subject, date and weeks).
    undo: (_r, p) => endpoints.studyPlans.create({ subject: p.subject, exam_date: p.exam_date, weeks: p.weeks }),
  });

  const onGenerate = async (values: GenerateValues) => {
    const r = await generate.mutate(values);
    if (!r.ok) return;
    setGenerating(false);
    if (r.data.kind === 'saved') {
      setSelectedId(r.data.plan.id);
      setSample(null);
    } else {
      setSample(r.data.sample);
    }
  };

  const startEdit = () => {
    if (!active) return;
    setDraft(toDraft(active));
    setSubjectError(undefined);
  };
  const cancelEdit = () => { setDraft(null); setSubjectError(undefined); };

  const saveEdit = async () => {
    if (!active || !draft) return;
    if (!draft.subject.trim()) { setSubjectError('Subject must not be empty.'); return; }
    setSubjectError(undefined);
    const r = await save.mutate({ id: active.id, draft });
    if (!r.ok) return;
    plans.mutate((prev) => (prev ?? []).map((p) => (p.id === r.data.id ? r.data : p)));
    setDraft(null);
  };

  const choose = async (p: StudyPlan) => {
    if (p.id === active?.id) return;
    // Switching away from an open draft would discard it, so ask first.
    if (dirty && !(await confirm({ title: 'Discard unsaved changes?', message: 'Your edits to this study plan have not been saved.', confirmLabel: 'Discard', cancelLabel: 'Keep editing', tone: 'danger' }))) return;
    setSelectedId(p.id);
    cancelEdit();
  };

  const onDelete = async (p: StudyPlan) => {
    const ok = await confirm({ title: `Delete “${p.subject}”?`, message: 'The plan is removed. You can undo right after.', confirmLabel: 'Delete', tone: 'danger' });
    if (!ok) return;
    const r = await remove.mutate(p);
    if (r.ok) { setSelectedId(null); cancelEdit(); }
  };

  const exportPdf = async (p: StudyPlan) => {
    try {
      // jspdf loads on click, so /study-plans does not ship it.
      const { exportStudyPlanToPDF } = await import('../utils/pdfExport');
      await exportStudyPlanToPDF(p.subject, p.exam_date, p.weeks);
      toast(`Exported “${p.subject}” to PDF`, 'success');
    } catch (e) {
      toast(`Couldn't export the PDF: ${errorText(e)}`, 'error');
    }
  };

  const openNew = () => setGenerating(true);
  usePageActions(<Button variant="primary" leadingIcon={<Plus size={16} />} onClick={openNew}>New plan</Button>);

  return (
    <div className="sp">
      <div className="sp-topline">
        <p className="sp-status" role="status">
          {aiChecking
            ? 'Checking whether AI is available…'
            : aiOnline
              ? <>AI is on <Badge tone="success" icon={false}>{health.data?.model}</Badge> Generated plans are saved.</>
              : 'AI is offline. A sample plan will be generated and will not be saved.'}
        </p>
        <nav aria-label="Related pages" className="sp-related">
          <span>Put it on your schedule:</span>
          <Link to="/calendar">Calendar</Link>
          <Link to="/tasks">Tasks</Link>
        </nav>
      </div>

      {sample && (
        <section className="sp-preview" aria-label="Sample plan preview">
          <div className="sp-preview-head">
            <SectionHeader level={2} title={sample.subject} />
            <Badge tone="warning">Sample, not saved</Badge>
          </div>
          <p>Sample preview, not saved. Turn on AI to generate a plan you can keep.</p>
          <PlanWeeks weeks={sample.weeks} label={`Sample plan for ${sample.subject}`} />
          <div className="sp-actions"><Button size="sm" variant="ghost" onClick={() => setSample(null)}>Dismiss preview</Button></div>
        </section>
      )}

      <PageState
        request={plans}
        what="study plans"
        skeleton={<div className="sp-layout"><Skeleton height="10rem" /><Skeleton height="18rem" /></div>}
        empty={{
          title: 'No study plans yet',
          description: 'Name a subject and an exam date and Cortex builds a week-by-week plan.',
          action: <Button variant="primary" leadingIcon={<Plus size={16} />} onClick={openNew}>New plan</Button>,
        }}
      >
        {(data) => (
          <div className="sp-layout">
            <div className="sp-rail">
              <nav aria-label="Your study plans">
                <ul className="sp-rail-list">
                  {data.map((p) => {
                    const exam = examCountdown(p.exam_date);
                    return (
                      <li key={p.id}>
                        <button type="button" className="sp-plan" aria-current={p.id === active?.id ? 'true' : undefined} onClick={() => void choose(p)}>
                          <span className="sp-plan-name">
                            {p.subject}
                            {p.id === recommendedPlan?.id && <Badge tone="info" icon={false}>Suggested next</Badge>}
                          </span>
                          <span className="sp-plan-meta">{plural(p.weeks.length, 'week')}{exam ? ` · ${exam.text}` : ''}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </nav>
            </div>

            {active && (
              <section className="sp-detail" aria-label={`Plan for ${active.subject}`}>
                {draft ? (
                  <PlanEditor draft={draft} onChange={setDraft} onSave={() => void saveEdit()} onCancel={cancelEdit} saving={save.isPending} dirty={dirty} subjectError={subjectError} />
                ) : (
                  <>
                    <div className="sp-detail-head">
                      <div className="sp-detail-title">
                        <h2 className="ds-title-section">{active.subject}</h2>
                        <div className="sp-meta">
                          <span>{plural(active.weeks.length, 'week')}</span>
                          {(() => {
                            const exam = examCountdown(active.exam_date);
                            return exam ? <Badge tone={exam.tone} icon={exam.tone !== 'neutral'}>{exam.text}</Badge> : <span>No exam date set</span>;
                          })()}
                        </div>
                      </div>
                      <div className="sp-actions">
                        <Button size="sm" onClick={startEdit}>Edit</Button>
                        <Button size="sm" onClick={() => void exportPdf(active)}>Export PDF</Button>
                        <Button size="sm" variant="ghost" onClick={() => void onDelete(active)}>Delete</Button>
                      </div>
                    </div>
                    <PlanWeeks weeks={active.weeks} label={`Weeks of ${active.subject}`} />
                  </>
                )}
              </section>
            )}
          </div>
        )}
      </PageState>

      <GeneratePlanDialog open={generating} aiOnline={aiOnline} aiChecking={aiChecking} busy={generate.isPending} onSubmit={(v) => void onGenerate(v)} onClose={() => setGenerating(false)} />
    </div>
  );
};
