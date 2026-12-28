import { useRef, useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Badge, Button, Field, Input, LoadingState, Select, SectionHeader, Table, Tabs, Textarea, type Column } from '../design/ui';
import { Clock } from '../design/icons';
import { ProfileStatusBadge } from '../components/subject/ProfileStatusBadge';
import { endpoints } from '../services/api';
import type { AISyllabusAssignment, Course, SubjectProfile } from '../services/api';
import '../components/curriculum/curriculum.css';

type Mode = 'subject' | 'assignments';
const MODES = [
  { id: 'subject', label: 'Build a subject' },
  { id: 'assignments', label: 'Assignments only' },
];
const MAX_MB = 10;
const ACCEPT = ['.pdf', '.docx', '.txt', '.md'];
const SKIP = 'skip';
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const priorityTone = (p: string) => (p === 'high' ? 'danger' : p === 'medium' ? 'warning' : 'success');
const today = () => new Date().toISOString().slice(0, 10);

/** Import tab (header-less): syllabus text or file -> parsed proposal -> you review -> confirm. Nothing is saved before Confirm. */
export const SyllabusImport = () => {
  const [mode, setMode] = useState<Mode>('subject');
  const [text, setText] = useState('');
  const [drag, setDrag] = useState(false);
  const [fileError, setFileError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const lastParse = useRef<(() => void) | null>(null);

  // Proposal review state
  const [profile, setProfile] = useState<SubjectProfile | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [credits, setCredits] = useState('');
  // Pending vault links proposed after the subject is confirmed.
  const [linkedCount, setLinkedCount] = useState<number | null>(null);

  // Assignments-only flow
  const [extracted, setExtracted] = useState<AISyllabusAssignment[]>([]);
  const [fallbackCourse, setFallbackCourse] = useState('');
  const courses = useRequest<Course[]>(['courses'], () => endpoints.courses.list(), { enabled: extracted.length > 0 });

  const reset = () => {
    setProfile(null);
    setName('');
    setCode('');
    setCredits('');
    setLinkedCount(null);
  };
  const loadProposal = (p: SubjectProfile, fallbackName: string) => {
    setProfile(p);
    setName(p.parsed?.title ?? fallbackName);
    setCode('');
    setCredits(p.parsed?.credits ? String(p.parsed.credits) : '');
    setLinkedCount(null);
  };
  const parsedToast = (r: { fallback: boolean }) => (r.fallback ? 'Parsed with the basic parser (AI is off or its budget is used). Check the details.' : 'Syllabus parsed. Review it before saving.');

  const parseText = useMutation((t: string) => endpoints.subjects.import({ text: t }), {
    success: parsedToast,
    error: "Couldn't parse the syllabus",
  });
  const parseFile = useMutation((f: File) => endpoints.subjects.importFile(f), {
    success: parsedToast,
    error: "Couldn't parse that file",
  });
  const confirm = useMutation(
    (v: { id: number; name?: string; code?: string; credits: number | null }) => endpoints.subjects.confirm(v.id, { name: v.name, code: v.code, credits: v.credits }),
    { invalidate: [['subjects']], success: (r) => `Created “${r.profile.parsed?.title ?? 'the subject'}”`, error: "Couldn't create the subject" },
  );
  const reject = useMutation((id: number) => endpoints.subjects.reject(id), {
    invalidate: [['subjects']],
    success: 'Proposal rejected. Nothing was added to your curriculum.',
    error: "Couldn't reject the proposal",
  });
  const extract = useMutation((t: string) => endpoints.ai.syllabus(t), {
    success: (r) => (r.assignments.length ? `Found ${plural(r.assignments.length, 'assignment')}` : 'No assignments found in that text'),
    error: "Couldn't extract assignments",
  });
  const addAll = useMutation(
    async (v: { items: AISyllabusAssignment[]; courses: Course[]; fallback: string }) => {
      const byName = new Map(v.courses.map((c) => [c.title.toLowerCase(), c]));
      const existing = await endpoints.assignments.list();
      const seen = new Set(existing.map((a) => a.title.toLowerCase()));
      let added = 0;
      for (const a of v.items) {
        if (seen.has(a.title.toLowerCase())) continue;
        const courseId = byName.get((a.course || '').toLowerCase())?.id ?? (v.fallback === SKIP ? undefined : Number(v.fallback));
        if (!courseId) continue;
        await endpoints.assignments.create({ title: a.title, due_date: a.due_date || today(), course_id: courseId, status: 'Not started' });
        seen.add(a.title.toLowerCase());
        added += 1;
      }
      return added;
    },
    {
      invalidate: [['assignments']],
      success: (added) => (added ? `Added ${plural(added, 'assignment')} to Assignments` : 'Nothing new to add: those assignments already exist or have no course'),
      error: "Couldn't add the assignments",
    },
  );

  const busy = parseText.isPending || parseFile.isPending || extract.isPending;
  const parseError = parseText.error ?? parseFile.error ?? extract.error;

  const runParse = async () => {
    if (!text.trim() || busy) return;
    setFileError('');
    lastParse.current = () => void runParse();
    if (mode === 'assignments') {
      const r = await extract.mutate(text);
      if (r.ok) setExtracted(r.data.assignments);
      return;
    }
    const r = await parseText.mutate(text);
    if (r.ok) loadProposal(r.data.profile, '');
  };

  const handleFile = async (file: File | null | undefined) => {
    if (!file) return;
    setFileError('');
    const ext = file.name.includes('.') ? file.name.slice(file.name.lastIndexOf('.')).toLowerCase() : '';
    if (!ACCEPT.includes(ext)) return setFileError(`${ext || 'That file type'} isn't supported. Use ${ACCEPT.join(', ')}.`);
    if (file.size > MAX_MB * 1024 * 1024) return setFileError(`That file is too large. The limit is ${MAX_MB} MB.`);
    lastParse.current = () => void handleFile(file);
    const r = await parseFile.mutate(file);
    if (r.ok) loadProposal(r.data.profile, file.name.replace(/\.[^.]+$/, ''));
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDrag(false);
    void handleFile(e.dataTransfer.files?.[0]);
  };

  const rawCredits = credits.trim();
  const creditsNum = Number(rawCredits);
  const creditsError = rawCredits !== '' && (!Number.isFinite(creditsNum) || creditsNum < 0 || creditsNum > 30) ? 'Enter credits between 0 and 30.' : undefined;
  const canConfirm = !!name.trim() && !creditsError;

  const onConfirm = async () => {
    if (!profile || !canConfirm) return;
    // The backend field is an integer: whole credits only.
    const credit = rawCredits === '' ? null : Math.round(creditsNum);
    const r = await confirm.mutate({ id: profile.id, name: name.trim(), code: code.trim() || undefined, credits: credit });
    if (!r.ok) return;
    setProfile(r.data.profile);
    // best-effort: confirming already succeeded; the link pass only adds a count of pending vault links.
    void Promise.resolve()
      .then(() => endpoints.kb.links.auto())
      .then((l) => setLinkedCount(l.queue.length))
      .catch(() => setLinkedCount(null));
  };
  const onReject = async () => {
    if (!profile) return;
    const r = await reject.mutate(profile.id);
    if (r.ok) setProfile(r.data.profile);
  };

  const courseList = courses.data ?? [];
  // Unmatched assignments go to your first course unless you choose another or skip them.
  const fallback = fallbackCourse || (courseList[0] ? String(courseList[0].id) : SKIP);
  const matches = (a: AISyllabusAssignment) => courseList.some((c) => c.title.toLowerCase() === (a.course || '').toLowerCase());
  const assignmentColumns: Column<AISyllabusAssignment>[] = [
    { id: 'title', header: 'Assignment', cell: (a) => <span className="sj-subtitle">{a.title}</span> },
    { id: 'course', header: 'Course', width: '24%', cell: (a) => (matches(a) ? a.course : <span className="sj-muted">{a.course ? `${a.course} (no match)` : 'No course'}</span>) },
    { id: 'due', header: 'Due', width: '130px', cell: (a) => <span className="sj-meta-item">{a.due_date || 'No date'}</span> },
    { id: 'priority', header: 'Priority', width: '110px', cell: (a) => <Badge tone={priorityTone(a.priority)}>{a.priority.charAt(0).toUpperCase() + a.priority.slice(1)}</Badge> },
  ];

  const canParse = !busy && text.trim().length > 0;

  return (
    <div className="sj-import">
      <Tabs items={MODES} value={mode} onChange={(m) => setMode(m as Mode)} label="What to extract from the syllabus" />
      <p className="sj-desc">
        {mode === 'subject'
          ? 'Parse a syllabus into a subject with its units and topics. You review the result and confirm before anything is saved.'
          : 'Pull assignment deadlines out of a syllabus and add them to your Assignments list, without creating a subject.'}
      </p>

      <div
        className={`sj-drop${drag ? ' is-over' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={onDrop}
      >
        <p className="sj-drop-title">Drop a syllabus file here</p>
        <p className="sj-drop-hint">PDF, DOCX, TXT or MD, up to {MAX_MB} MB</p>
        <Button disabled={busy || mode === 'assignments'} onClick={() => fileRef.current?.click()}>Choose file</Button>
        {mode === 'assignments' && <p className="sj-drop-hint">Files are parsed into subjects only. For assignments, paste the text below.</p>}
        <input
          ref={fileRef}
          className="sj-hidden-input"
          type="file"
          accept={ACCEPT.join(',')}
          aria-label="Syllabus file"
          tabIndex={-1}
          onChange={(e) => { void handleFile(e.target.files?.[0]); e.target.value = ''; }}
        />
      </div>

      <div className="sj-or" aria-hidden="true">or paste text</div>

      <Field label="Syllabus text">
        <Textarea rows={7} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste your syllabus text here..." />
      </Field>

      {fileError && <p className="sj-error" role="alert">{fileError}</p>}
      {parseError && !busy && (
        <div className="sj-error" role="alert">
          <span>{parseError.userMessage}{parseError.kind === 'timeout' && ' A slow parse may still have saved a proposal: check My subjects before you retry.'}</span>
          <Button size="sm" onClick={() => lastParse.current?.()}>Retry</Button>
        </div>
      )}
      {busy && (
        <div className="sj-parse-status">
          <LoadingState compact label={mode === 'subject' ? 'Parsing the syllabus. This can take up to a minute.' : 'Looking for assignments. This can take up to a minute.'} />
        </div>
      )}

      <div>
        <Button variant="primary" disabled={!canParse} loading={busy} onClick={() => void runParse()}>
          {mode === 'subject' ? 'Parse syllabus' : 'Extract assignments'}
        </Button>
      </div>

      {mode === 'subject' && profile && (
        <section className="sj-section" aria-label="Parsed proposal">
          <div className="sj-panel">
            <div className="sj-panel-head">
              <div className="sj-stack">
                <h2 className="sj-title">{profile.parsed?.title || name || 'Untitled Subject'}</h2>
                <div className="sj-meta">
                  {profile.semester && <span className="sj-meta-item">{profile.semester}</span>}
                  {profile.parsed?.credits != null && <span className="sj-meta-item">{plural(profile.parsed.credits, 'credit')}</span>}
                  <span className="sj-meta-item">{plural(profile.parsed?.units.length ?? 0, 'unit')}</span>
                </div>
              </div>
              <ProfileStatusBadge status={profile.status} />
            </div>

            {profile.status === 'proposed' && (
              <>
                <div className="sj-form-grid">
                  <Field label="Name" required error={!name.trim() ? 'A subject needs a name.' : undefined}>
                    <Input value={name} onChange={(e) => setName(e.target.value)} />
                  </Field>
                  <Field label="Code" help="Optional, for example CS101">
                    <Input value={code} onChange={(e) => setCode(e.target.value)} />
                  </Field>
                  <Field label="Credits" error={creditsError}>
                    <Input type="number" min={0} max={30} value={credits} onChange={(e) => setCredits(e.target.value)} />
                  </Field>
                </div>
                <div className="sj-row">
                  <Button variant="primary" loading={confirm.isPending} disabled={!canConfirm || reject.isPending} onClick={() => void onConfirm()}>Confirm and create subject</Button>
                  <Button disabled={confirm.isPending} loading={reject.isPending} onClick={() => void onReject()}>Reject</Button>
                  <Button variant="ghost" disabled={confirm.isPending} onClick={reset}>Review later</Button>
                </div>
                <p className="sj-note">Review later keeps this proposal under My subjects, so you can confirm it any time.</p>
              </>
            )}

            {profile.status === 'confirmed' && (
              <>
                {linkedCount !== null && (
                  <p className="sj-note" role="status">
                    {plural(linkedCount, 'vault link')} proposed from this syllabus. Review them in the Second Brain.
                  </p>
                )}
                <div className="sj-row">
                  <Link className="ds-btn ds-btn-primary ds-btn-md" to={`/subjects/profiles/${profile.id}`}><span className="ds-btn-label">Open subject workspace</span></Link>
                  <Link className="ds-btn ds-btn-secondary ds-btn-md" to="/subjects"><span className="ds-btn-label">View all subjects</span></Link>
                </div>
              </>
            )}

            {profile.status === 'rejected' && (
              <div className="sj-row">
                <Button onClick={reset}>Try a different syllabus</Button>
                <Link className="ds-btn ds-btn-ghost ds-btn-md" to="/subjects"><span className="ds-btn-label">View all subjects</span></Link>
              </div>
            )}
          </div>

          <SectionHeader level={2} title="Parsed syllabus" description="What was found in the text. Units and topics become editable after you confirm." />
          {(profile.parsed?.units ?? []).length === 0 ? (
            <p className="sj-note">No units were detected in this syllabus.</p>
          ) : (
            <div className="sj-units-grid">
              {profile.parsed?.units.map((unit, i) => (
                <div key={i} className="sj-unit">
                  <div className="sj-unit-head">
                    <Badge icon={false} variant="outline">{`Unit ${i + 1}`}</Badge>
                    <span className="sj-subtitle">{unit.title}</span>
                  </div>
                  {unit.description && <p className="sj-note">{unit.description}</p>}
                  {unit.topics.length > 0 && (
                    <div className="sj-tags">
                      {unit.topics.map((t, j) => <Badge key={j} icon={false} tone="primary">{t.name}</Badge>)}
                    </div>
                  )}
                  {unit.deadlines.length > 0 && (
                    <p className="sj-meta"><Clock size={14} aria-hidden="true" /><span>{unit.deadlines.join(' · ')}</span></p>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {mode === 'assignments' && extracted.length > 0 && (
        <section className="sj-section" aria-label="Extracted assignments">
          <SectionHeader
            level={2}
            title={`Found ${plural(extracted.length, 'assignment')}`}
            description="Matched to your courses by name. Existing assignments with the same title are skipped."
            actions={
              <Button
                variant="primary"
                loading={addAll.isPending}
                disabled={courseList.length === 0}
                onClick={() => void addAll.mutate({ items: extracted, courses: courseList, fallback })}
              >
                Add all to Assignments
              </Button>
            }
          />
          {courses.status === 'ready' && courseList.length === 0 && (
            <p className="sj-note">You have no courses yet, so assignments cannot be added. Add a course first.</p>
          )}
          {courseList.length > 0 && (
            <Field label="Assignments with no matching course" help="Choose where to add them, or skip them.">
              <Select value={fallback} onChange={(e) => setFallbackCourse(e.target.value)}>
                {courseList.map((c) => <option key={c.id} value={c.id}>{`Add to ${c.title}`}</option>)}
                <option value={SKIP}>Skip them</option>
              </Select>
            </Field>
          )}
          <Table caption="Extracted assignments" columns={assignmentColumns} rows={extracted} rowKey={(a) => `${a.title}-${a.due_date}`} />
        </section>
      )}
    </div>
  );
};

export default SyllabusImport;
