import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Page } from '../app/Page';
import { PageState } from '../app/PageState';
import { useDocumentTitle } from '../app/useRouteMeta';
import { useMutation } from '../data/useMutation';
import { Badge, Breadcrumb, Button, Checkbox, EmptyState, SectionHeader, Skeleton } from '../design/ui';
import { useSubject, type SubjectUnit } from '../hooks/useSubject';
import { Summary } from '../components/summary/Summary';
import { endpoints } from '../services/api';
import type { SummaryGenerateResponse } from '../services/api';
import '../components/curriculum/curriculum.css';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Curriculum subject page: its units, and one combined summary of the units you tick. Routed at /subjects/:id. */
export const Subject = () => {
  const { id } = useParams<{ id: string }>();
  const subjectId = Number(id);
  const { subject, units } = useSubject(subjectId);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [summary, setSummary] = useState<SummaryGenerateResponse | null>(null);
  useDocumentTitle(subject.data?.name);

  const generate = useMutation((ids: number[]) => endpoints.summaries.generate(ids), {
    success: (r) => (r.cached ? 'Loaded the saved summary' : 'Summary generated'),
    error: "Couldn't generate the summary",
  });

  const toggle = (unitId: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(unitId)) next.delete(unitId);
      else next.add(unitId);
      return next;
    });

  const onGenerate = async () => {
    const ids = [...selected].sort((a, b) => a - b);
    if (ids.length === 0) return;
    setSummary(null);
    const r = await generate.mutate(ids);
    if (r.ok) setSummary(r.data);
  };

  const unitRows: SubjectUnit[] = useMemo(() => units.data ?? [], [units.data]);
  const s = subject.data;
  const breadcrumb = (
    <Breadcrumb items={[{ label: 'Subjects', to: '/subjects' }, { label: 'Catalogue', to: '/subjects?tab=catalogue' }, { label: s?.code ?? 'Subject' }]} />
  );

  if (subject.status === 'error' && subject.error?.status === 404) {
    return (
      <Page title="Subject" breadcrumb={breadcrumb}>
        <EmptyState
          title="Subject not found"
          description="This subject may have been removed from the catalogue."
          action={<Link className="ds-btn ds-btn-primary ds-btn-md" to="/subjects?tab=catalogue"><span className="ds-btn-label">Back to the catalogue</span></Link>}
        />
      </Page>
    );
  }

  return (
    <Page title={s?.name ?? 'Subject'} description={s?.description ?? undefined} breadcrumb={breadcrumb}>
      <div className="sj">
        <PageState request={subject} what="subject" skeleton={<Skeleton height="2rem" width="50%" />} isEmpty={() => false}>
          {(sub) => (
            <div className="sj-meta">
              <Badge icon={false} variant="outline">{sub.code}</Badge>
              {sub.semester != null && <span className="sj-meta-item">Semester {sub.semester}</span>}
              <span className="sj-meta-item">{plural(sub.credits, 'credit')}</span>
              <span className="sj-meta-item">{plural(sub.unit_count, 'unit')}</span>
            </div>
          )}
        </PageState>

        <section className="sj-section" aria-label="Units">
          <SectionHeader level={2} title="Units" description="Open a unit for its materials, quiz and summary, or tick units to summarise them together." />
          <PageState
            request={units}
            what="units"
            skeleton={<div className="sj-units-grid">{[0, 1, 2].map((k) => <Skeleton key={k} height="7rem" />)}</div>}
            empty={{ title: 'No units yet', description: 'This subject has no units. Units are added by the owner account.' }}
          >
            {(rows) => (
              <div className="sj-units-grid">
                {rows.map((u) => (
                  <div key={u.id} className={`sj-unit-card${selected.has(u.id) ? ' is-selected' : ''}`}>
                    <div className="sj-unit-card-top">
                      <Badge icon={false} variant="outline">{`Unit ${u.unit_number}`}</Badge>
                      <Checkbox label="Summarize" aria-label={`Select unit ${u.unit_number} for summary`} checked={selected.has(u.id)} onChange={() => toggle(u.id)} />
                    </div>
                    <span className="sj-unit-card-name">{u.name}</span>
                    {u.description && <span className="sj-unit-card-desc">{u.description}</span>}
                    <div className="sj-unit-card-foot">
                      <span className="sj-meta-item sj-muted">{u.material_count === null ? 'Materials unavailable' : plural(u.material_count, 'material')}</span>
                      <Link className="ds-btn ds-btn-secondary ds-btn-sm" to={`/units/${u.id}`} aria-label={`Open unit ${u.unit_number}: ${u.name}`}>
                        <span className="ds-btn-label">Open</span>
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </PageState>
        </section>

        {unitRows.length > 0 && (
          <section className="sj-section" aria-label="Combined summary">
            <SectionHeader level={2} title="Generate a summary" description="Combine the ticked units into one summary. The result is saved, so asking again for the same units is instant." />
            <div className="sj-row">
              <Button variant="primary" loading={generate.isPending} disabled={selected.size === 0} onClick={() => void onGenerate()}>Generate summary</Button>
              {selected.size > 0 && <Button variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>}
              <span className="sj-note" role="status">
                {selected.size === 0 ? 'Tick units above to combine them into one summary.' : `${plural(selected.size, 'unit')} selected`}
              </span>
            </div>
            {summary && (
              <Summary
                title={selected.size > 1 ? `Summary of ${selected.size} units` : `Unit ${unitRows.find((u) => u.id === [...selected][0])?.unit_number ?? ''}`.trim()}
                content={summary.summary.content}
                keyPoints={summary.summary.key_points}
                cached={summary.cached}
              />
            )}
          </section>
        )}
      </div>
    </Page>
  );
};

export default Subject;
