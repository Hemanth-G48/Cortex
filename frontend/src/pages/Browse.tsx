import { useEffect, useMemo, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { PageState } from '../app/PageState';
import { useRequest } from '../data/useRequest';
import { EmptyState, Skeleton } from '../design/ui';
import { InstitutionCard } from '../components/curriculum/InstitutionCard';
import { ProgramCard } from '../components/curriculum/ProgramCard';
import { SemesterGroup } from '../components/curriculum/SemesterGroup';
import { endpoints } from '../services/api';
import type { Institution, Program, Subject } from '../services/api';
import '../components/curriculum/curriculum.css';

const cardSkeleton = (n: number) => (
  <div className="sj-cards">{Array.from({ length: n }, (_, i) => <Skeleton key={i} height="4.5rem" />)}</div>
);

const Level = ({ step, title, hint, children }: { step: number; title: string; hint?: ReactNode; children: ReactNode }) => (
  <section className="sj-level" aria-label={title}>
    <h2 className="sj-level-head">
      <span className="sj-level-step" aria-hidden="true">{step}</span>
      <span className="sj-level-title">{title}</span>
    </h2>
    {hint !== undefined && <p className="sj-level-hint">{hint}</p>}
    {children}
  </section>
);

const countLabel = (n: number | undefined, one: string, many: string) => (n === undefined ? '\u00a0' : `${n} ${n === 1 ? one : many}`);

/** Catalogue tab (header-less): institution, then program, then its subjects by semester. The selection lives in the URL. */
export const Browse = () => {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const instId = Number(params.get('inst')) || null;
  const progId = Number(params.get('prog')) || null;

  const institutions = useRequest<Institution[]>(['curriculum', 'institutions'], () => endpoints.curriculum.institutions());
  const programs = useRequest<Program[]>(['curriculum', 'programs', instId], () => endpoints.curriculum.programs(instId as number), { enabled: instId !== null });
  const subjects = useRequest<Subject[]>(['curriculum', 'subjects', progId], () => endpoints.curriculum.subjects(progId as number), { enabled: progId !== null });

  const select = (patch: Record<string, string | null>) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      for (const [k, v] of Object.entries(patch)) {
        if (v) next.set(k, v);
        else next.delete(k);
      }
      return next;
    }, { replace: true });

  // A single institution or program is selected for you.
  const onlyInstitution = institutions.data?.length === 1 ? institutions.data[0].id : null;
  useEffect(() => {
    if (instId === null && onlyInstitution !== null) select({ inst: String(onlyInstitution) });
  }, [instId, onlyInstitution]); // eslint-disable-line react-hooks/exhaustive-deps
  const onlyProgram = programs.data?.length === 1 ? programs.data[0].id : null;
  useEffect(() => {
    if (instId !== null && progId === null && onlyProgram !== null) select({ prog: String(onlyProgram) });
  }, [instId, progId, onlyProgram]); // eslint-disable-line react-hooks/exhaustive-deps

  const semesterGroups = useMemo(() => {
    const groups = new Map<string, Subject[]>();
    for (const s of subjects.data ?? []) {
      // The label is resolved by the backend: render it verbatim.
      const key = s.semester_label ?? 'Other';
      groups.set(key, [...(groups.get(key) ?? []), s]);
    }
    return [...groups.entries()];
  }, [subjects.data]);

  return (
    <div className="sj">
      <p className="sj-desc">Explore institutions, programs and subjects from the public catalogue, then open a subject for its units, materials, summaries and quizzes.</p>
      <div className="sj-cascade">
        <Level step={1} title="Institution" hint={countLabel(institutions.data?.length, 'institution', 'institutions')}>
          <PageState
            request={institutions}
            what="institutions"
            skeleton={cardSkeleton(2)}
            empty={{ title: 'No institutions yet', description: 'The catalogue is empty. Institutions are added by the owner account.' }}
          >
            {(rows) => (
              <div className="sj-cards">
                {rows.map((i) => (
                  <InstitutionCard key={i.id} institution={i} selected={i.id === instId} onClick={() => select({ inst: String(i.id), prog: null })} />
                ))}
              </div>
            )}
          </PageState>
        </Level>

        <Level step={2} title="Program" hint={countLabel(instId === null ? undefined : programs.data?.length, 'program', 'programs')}>
          {instId === null ? (
            <EmptyState compact title="Pick an institution" description="Its programs appear here." />
          ) : (
            <PageState request={programs} what="programs" skeleton={cardSkeleton(1)} empty={{ title: 'No programs', description: 'This institution has no active programs yet.' }}>
              {(rows) => (
                <div className="sj-cards">
                  {rows.map((p) => (
                    <ProgramCard key={p.id} program={p} selected={p.id === progId} onClick={() => select({ prog: String(p.id) })} />
                  ))}
                </div>
              )}
            </PageState>
          )}
        </Level>

        <Level step={3} title="Subjects">
          {progId === null ? (
            <EmptyState compact title="Pick a program" description="Its subjects appear here, grouped by semester." />
          ) : (
            <PageState request={subjects} what="subjects" skeleton={cardSkeleton(3)} empty={{ title: 'No subjects', description: 'This program has no subjects yet.' }}>
              {() => (
                <>
                  {semesterGroups.map(([label, group]) => (
                    <SemesterGroup key={label} label={label} subjects={group} onOpenSubject={(id) => navigate(`/subjects/${id}`)} />
                  ))}
                </>
              )}
            </PageState>
          )}
        </Level>
      </div>
    </div>
  );
};

export default Browse;
