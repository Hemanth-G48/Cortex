import { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Page } from '../app/Page';
import { PageState } from '../app/PageState';
import { useDocumentTitle } from '../app/useRouteMeta';
import { useMutation } from '../data/useMutation';
import { invalidate } from '../data/cache';
import { Breadcrumb, Button, EmptyState, Field, Pagination, SectionHeader, Select, Skeleton } from '../design/ui';
import { useQuiz } from '../hooks/useQuiz';
import { MATERIALS_PAGE_SIZE, useUnit } from '../hooks/useUnit';
import { endpoints } from '../services/api';
import type { SummaryGenerateResponse } from '../services/api';
import { MaterialSearch } from '../components/curriculum/MaterialSearch';
import { MaterialUpload } from '../components/curriculum/MaterialUpload';
import { MaterialList } from '../components/curriculum/MaterialList';
import { Quiz } from '../components/quiz/Quiz';
import { QuizHistory } from '../components/quiz/QuizHistory';
import { Summary } from '../components/summary/Summary';
import '../components/curriculum/curriculum.css';

const DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
type Difficulty = (typeof DIFFICULTIES)[number];

const linkBtn = (to: string, label: string) => (
  <Link key={to} className="ds-btn ds-btn-secondary ds-btn-md" to={to}><span className="ds-btn-label">{label}</span></Link>
);

// Keyed by the route id, so switching units remounts the page and its quiz and summary state start fresh.
export const Unit = () => {
  const { id } = useParams<{ id: string }>();
  return <UnitView key={id} />;
};

const UnitView = () => {
  const { id } = useParams<{ id: string }>();
  const unitId = Number(id);
  const [params, setParams] = useSearchParams();
  const query = params.get('q') ?? '';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const { unit, subject, materials } = useUnit(unitId, query, page);

  const [difficulty, setDifficulty] = useState<Difficulty>('medium');
  const quiz = useQuiz();
  const [summary, setSummary] = useState<SummaryGenerateResponse | null>(null);
  const [historyKey, setHistoryKey] = useState(0);
  const makeSummary = useMutation(() => endpoints.summaries.generate([unitId]), {
    success: (r) => (r.cached ? 'Loaded the saved summary' : 'Summary generated'),
    error: "Couldn't generate the summary",
  });

  useDocumentTitle(unit.data ? `Unit ${unit.data.unit_number}: ${unit.data.name}` : undefined);

  // Refresh the quiz history panel after a new attempt is scored.
  useEffect(() => {
    if (quiz.phase === 'result') setHistoryKey((k) => k + 1);
  }, [quiz.phase]);

  const setList = useCallback(
    (next: { q?: string; page?: number }) =>
      setParams((p) => {
        const out = new URLSearchParams(p);
        if (next.q !== undefined) {
          if (next.q) out.set('q', next.q);
          else out.delete('q');
          out.delete('page');
        }
        if (next.page !== undefined) {
          if (next.page > 1) out.set('page', String(next.page));
          else out.delete('page');
        }
        return out;
      }, { replace: true }),
    [setParams],
  );

  const onSearch = useCallback((q: string) => setList({ q }), [setList]);
  const generateQuiz = () => {
    setSummary(null);
    void quiz.generate(unitId, difficulty, 10);
  };
  const generateSummary = async () => {
    setSummary(null);
    const r = await makeSummary.mutate(undefined);
    if (r.ok) setSummary(r.data);
  };
  const onUploaded = () => invalidate(['materials', unitId]);

  const u = unit.data;
  const s = subject.data;
  const breadcrumb = (
    <Breadcrumb
      items={[
        { label: 'Subjects', to: '/subjects' },
        { label: 'Catalogue', to: '/subjects?tab=catalogue' },
        ...(s ? [{ label: s.code, to: `/subjects/${s.id}` }] : []),
        { label: u ? `Unit ${u.unit_number}` : 'Unit' },
      ]}
    />
  );

  if (!Number.isFinite(unitId) || (unit.status === 'error' && unit.error?.status === 404)) {
    return (
      <Page title="Unit" breadcrumb={breadcrumb}>
        <EmptyState
          title="Unit not found"
          description="This unit may have been removed."
          action={<Link className="ds-btn ds-btn-primary ds-btn-md" to={s ? `/subjects/${s.id}` : '/subjects?tab=catalogue'}><span className="ds-btn-label">{s ? 'Back to subject' : 'Back to the catalogue'}</span></Link>}
        />
      </Page>
    );
  }

  const busy = quiz.phase === 'generating' || quiz.phase === 'submitting';
  const total = materials.data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / MATERIALS_PAGE_SIZE));

  return (
    <Page
      title={u ? `Unit ${u.unit_number} — ${u.name}` : 'Unit'}
      description={u?.description ?? undefined}
      breadcrumb={breadcrumb}
      // A unit has no KB topic id, so these open unscoped until a unit-to-topic mapping exists.
      actions={<>{linkBtn('/practice', 'Practice')}{linkBtn('/knowledge-base', 'Notes')}{linkBtn('/tutor', 'Tutor')}</>}
    >
      <div className="sj">
        <PageState request={unit} what="unit" skeleton={<Skeleton height="6rem" />} isEmpty={() => false}>
          {() => (
            <>
              <section className="sj-section" aria-label="AI study tools">
                <SectionHeader level={2} title="AI study tools" description="Generate a quiz or a summary from this unit's materials." />
                <div className="sj-toolbar">
                  <Field label="Quiz difficulty">
                    <Select value={difficulty} onChange={(e) => setDifficulty(e.target.value as Difficulty)}>
                      {DIFFICULTIES.map((d) => <option key={d} value={d}>{d[0].toUpperCase() + d.slice(1)}</option>)}
                    </Select>
                  </Field>
                  <Button variant="primary" loading={quiz.phase === 'generating'} disabled={busy} onClick={generateQuiz}>Generate quiz</Button>
                  <Button loading={makeSummary.isPending} onClick={() => void generateSummary()}>Generate summary</Button>
                </div>
                {quiz.error && (
                  <div className="sj-error" role="alert">
                    <span>{quiz.error}</span>
                    <Button size="sm" onClick={generateQuiz}>Retry</Button>
                  </div>
                )}
                {quiz.quiz && (
                  <Quiz quiz={quiz.quiz} onSubmit={quiz.submit} onExit={quiz.reset} onRetry={() => void quiz.generate(unitId, difficulty, 10)} />
                )}
                {summary && (
                  <Summary title={u ? `Unit ${u.unit_number} summary` : 'Summary'} content={summary.summary.content} keyPoints={summary.summary.key_points} cached={summary.cached} />
                )}
              </section>

              <section className="sj-section" aria-label="Materials">
                <SectionHeader level={2} title="Materials" description="Files for this unit. Quizzes and summaries are built from them." />
                <MaterialUpload unitId={unitId} subjectId={u?.subject_id} onUploaded={onUploaded} />
                <MaterialSearch value={query} onChange={onSearch} />
                <PageState
                  request={materials}
                  what="materials"
                  skeleton={<Skeleton height="4rem" />}
                  isEmpty={(r) => r.items.length === 0 && !query}
                  empty={{ title: 'No materials yet', description: 'Upload a PDF, DOCX, TXT or MD file above to build this unit\'s library.' }}
                >
                  {(r) => (
                    <>
                      <MaterialList items={r.items} query={query} onClearQuery={() => onSearch('')} />
                      <Pagination
                        page={page}
                        pageCount={pageCount}
                        onPageChange={(p) => setList({ page: p })}
                        summary={`${total} ${total === 1 ? 'material' : 'materials'}`}
                      />
                    </>
                  )}
                </PageState>
              </section>

              <section className="sj-section" aria-label="Quiz history">
                <SectionHeader level={2} title="Quiz history" />
                <QuizHistory reloadKey={historyKey} />
              </section>
            </>
          )}
        </PageState>
      </div>
    </Page>
  );
};

export default Unit;
