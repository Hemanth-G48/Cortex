import { useState } from 'react';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Button, Dialog, Field, Select, Skeleton, Tag, useToast, type Tone } from '../design/ui';
import { inlineError } from '../components/insights/helpers';
import { Meter } from '../components/insights/Meter';
import { Notice } from '../components/insights/Notice';
import '../components/insights/insights.css';
import { endpoints, type SubjectProfile, type UserSkillItem } from '../services/api';

const LEVELS = ['None', 'Novice', 'Developing', 'Proficient', 'Advanced', 'Expert'];
const levelLabel = (level: number) => LEVELS[Math.min(5, Math.max(0, Math.round(level)))] ?? 'Novice';
const levelTone = (level: number): Tone => (level >= 4 ? 'success' : level >= 3 ? 'info' : level >= 2 ? 'warning' : 'neutral');
const meterTone = (level: number) => (level >= 4 ? 'success' : level >= 3 ? 'info' : level >= 2 ? 'warning' : 'primary');

type Format = 'markdown' | 'json';

const GridSkeleton = (
  <div className="ig-cards">
    {Array.from({ length: 6 }, (_, i) => <div key={i} className="ig-card ig-stack"><Skeleton height="1rem" width="60%" /><Skeleton height="0.5rem" /><Skeleton height="0.75rem" width="40%" /></div>)}
  </div>
);

/** Skills tab: the skill profile derived from topics and mastery; map a confirmed subject; export the portfolio. Header-less hub panel. */
export const Skills = () => {
  const { toast } = useToast();
  const skills = useRequest<UserSkillItem[]>(['insights', 'skills'], async () => (await endpoints.kb.skills.profile()).skills ?? []);
  const subjectsReq = useRequest<SubjectProfile[]>(['insights', 'subjects'], async () => ((await endpoints.subjects.list()).items ?? []).filter((s) => s.status === 'confirmed'));
  const subjects = subjectsReq.data ?? [];
  const [choice, setChoice] = useState<number | null>(null);
  const subjectId = choice ?? (subjects.length ? (subjects[0].curriculum_subject_id ?? subjects[0].id) : null);

  const [preview, setPreview] = useState<{ format: Format; text: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<Format | null>(null);

  const map = useMutation((id: number) => endpoints.kb.skills.map(id), {
    invalidate: [['insights', 'skills']],
    success: 'Skill profile updated from the subject.',
    error: "Couldn't map the subject",
  });
  const exportSkills = useMutation((format: Format) => endpoints.kb.skills.export(format), { error: "Couldn't export the skills" });
  const busy = map.isPending || exportSkills.isPending;

  const mapSubject = async () => {
    if (subjectId == null) return;
    setActionError(null);
    const r = await map.mutate(subjectId);
    if (!r.ok) setActionError(inlineError(r.error));
  };

  const openExport = async (format: Format) => {
    if (busy) return;
    setActionError(null);
    setExporting(format);
    const r = await exportSkills.mutate(format);
    setExporting(null);
    if (r.ok) setPreview({ format, text: r.data.content });
    else setActionError(inlineError(r.error));
  };

  const saveFile = () => {
    if (!preview) return;
    const name = `skills-portfolio.${preview.format === 'json' ? 'json' : 'md'}`;
    const url = URL.createObjectURL(new Blob([preview.text], { type: preview.format === 'json' ? 'application/json' : 'text/markdown' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
    toast(`Downloaded ${name}`, 'success');
  };

  return (
    <div className="ig">
      <p className="ig-intro">Skills derived from your topics and mastery — interview scores and practice nudges keep the profile fresh.</p>
      {actionError && <Notice tone="danger" role="alert">{actionError}</Notice>}

      <div className="ig-card ig-toolbar" role="group" aria-label="Map and export">
        <Field label="Subject to map to skills" help="Maps a confirmed subject's topics to skills.">
          <Select value={subjectId ?? ''} onChange={(e) => setChoice(Number(e.target.value) || null)} disabled={subjects.length === 0}>
            {subjects.length === 0 && <option value="">No confirmed subjects</option>}
            {subjects.map((s) => (
              <option key={s.id} value={s.curriculum_subject_id ?? s.id}>{s.parsed?.title ?? `Subject #${s.id}`}</option>
            ))}
          </Select>
        </Field>
        <Button variant="primary" loading={map.isPending} disabled={subjectId == null} onClick={() => void mapSubject()}>Map subject</Button>
        <div className="ig-spacer ig-row">
          <Button loading={exporting === 'markdown'} onClick={() => void openExport('markdown')}>Export Markdown</Button>
          <Button loading={exporting === 'json'} onClick={() => void openExport('json')}>Export JSON</Button>
        </div>
      </div>
      {subjectsReq.status === 'error' && (
        <Notice tone="warning" action={<Button size="sm" onClick={subjectsReq.reload}>Retry</Button>}>
          Couldn't load your subjects, so a subject can't be mapped right now.
        </Notice>
      )}

      <PageState
        request={skills}
        what="skills"
        skeleton={GridSkeleton}
        empty={{
          title: 'No skills mapped yet',
          description: subjects.length ? 'Pick a confirmed subject above and map it to build your skill profile, or complete an interview to seed it.' : 'Confirm a subject in Subjects first, then map it here to build your skill profile. Completing an interview also seeds it.',
          action: subjects.length ? <Button variant="primary" loading={map.isPending} onClick={() => void mapSubject()}>Map subject</Button> : undefined,
        }}
      >
        {(list) => (
          <ul className="ig-cards">
            {list.map((s) => {
              const pct = Math.round(s.mastery * 100);
              return (
                <li key={s.skill_id} className="ig-card ig-skill">
                  <div className="ig-row">
                    <h3 className="ds-title-card ig-grow">{s.name}</h3>
                    <Badge tone={levelTone(s.level)}>Level {s.level} · {levelLabel(s.level)}</Badge>
                  </div>
                  <Meter value={pct} label={`${s.name} mastery`} tone={meterTone(s.level)} />
                  <p className="ig-small ig-muted ig-num">{pct}% mastery</p>
                  {s.contributing_topics.length > 0 && (
                    <div className="ig-row">
                      {s.contributing_topics.slice(0, 5).map((t) => <Tag key={t.topic_id}>{t.topic_name}</Tag>)}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </PageState>

      <Dialog
        open={preview !== null}
        title={`Skill portfolio (${preview?.format ?? 'markdown'})`}
        description="A preview of the file. Download it to keep a copy."
        size="lg"
        onClose={() => setPreview(null)}
        footer={
          <>
            <Button onClick={() => setPreview(null)}>Close</Button>
            <Button variant="primary" onClick={saveFile}>Download file</Button>
          </>
        }
      >
        <pre className="ig-pre">{preview?.text}</pre>
      </Dialog>
    </div>
  );
};
