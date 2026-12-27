import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePageActions } from '../app/pageContext';
import { PageState } from '../app/PageState';
import { Badge, Button, EmptyState, Field, Input, Select, SearchInput, TabPanel, Tabs, Textarea, useConfirm } from '../design/ui';
import { Plus } from '../design/icons';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { endpoints } from '../services/api';
import type { Note } from '../services/api';
import { localIso } from '../utils/localDate';
import '../components/kb/secondBrain.css';

/**
 * Tiny markdown-ish renderer (headings, bold, italics, inline code, lists).
 * Every line is HTML-escaped BEFORE any tag is added, so note text can never inject markup.
 */
const renderMarkdown = (text: string) => {
  const inline = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.+?)\*/g, '<em>$1</em>')
      .replace(/`(.+?)`/g, '<code>$1</code>');
  const out: string[] = [];
  let inList = false;
  const closeList = () => {
    if (inList) out.push('</ul>');
    inList = false;
  };
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    if (/^#{1,3}\s/.test(line)) {
      closeList();
      const level = line.match(/^(#+)/)![1].length;
      out.push(`<h${level}>${inline(line.replace(/^#+\s/, ''))}</h${level}>`);
    } else if (/^\s*[-*]\s/.test(line)) {
      if (!inList) out.push('<ul>');
      inList = true;
      out.push(`<li>${inline(line.replace(/^\s*[-*]\s/, ''))}</li>`);
    } else {
      closeList();
      if (line.trim() !== '') out.push(`<p>${inline(line)}</p>`);
    }
  }
  closeList();
  return out.join('\n');
};

type SaveState = 'saved' | 'dirty' | 'saving' | 'error';

const MODES = [
  { id: 'edit', label: 'Edit' },
  { id: 'preview', label: 'Preview' },
];

/**
 * Quick notes (`/notes`). This is its own store, separate from the indexed documents in the Library tab.
 * Edits stay in the editor until saved; switching notes or leaving the tab with unsaved edits asks first.
 */
export const Notes = () => {
  const notes = useRequest(['notes', 'list'], () => endpoints.notes.list());
  const courses = useRequest(['courses', 'list'], () => endpoints.courses.list());
  const confirm = useConfirm();

  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [courseId, setCourseId] = useState(0);
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [dirty, setDirty] = useState(false);

  // Payloads are written out at the call so the API contract audit can read the keys sent.
  const create = useMutation(() => endpoints.notes.create({ title: 'Untitled', content: '', course_id: courses.data?.[0]?.id ?? 0, created_date: localIso(), pinned: false }), { invalidate: [['notes']], success: 'Note created', error: 'Could not create the note' });
  const update = useMutation(
    (v: { id: number; title: string; content: string; courseId: number; createdDate: string }) =>
      endpoints.notes.update(v.id, { title: v.title, content: v.content, course_id: v.courseId, created_date: v.createdDate }),
    { invalidate: [['notes']], error: 'Save failed' },
  );
  const pin = useMutation((n: Note) => endpoints.notes.pin(n.id), {
    invalidate: [['notes']],
    success: (_r, n) => (n.pinned ? `Unpinned “${n.title}”` : `Pinned “${n.title}”`),
    error: 'Could not change the pin',
  });
  const remove = useMutation((n: Note) => endpoints.notes.delete(n.id), { invalidate: [['notes']], success: (_r, n) => `Deleted “${n.title}”`, error: 'Could not delete the note' });
  const { mutate: createMutate } = create;
  const { mutate: updateMutate } = update;
  const { mutate: pinMutate } = pin;
  const { mutate: removeMutate } = remove;

  const selectNote = useCallback((n: Note) => {
    setSelectedId(n.id);
    setTitle(n.title);
    setContent(n.content ?? '');
    setCourseId(n.course_id);
    setDirty(false);
    setMode('edit');
  }, []);

  // Open the first note once, when the list first arrives.
  const opened = useRef(false);
  useEffect(() => {
    if (!opened.current && notes.data && notes.data.length > 0) {
      opened.current = true;
      selectNote(notes.data[0]);
    }
  }, [notes.data, selectNote]);

  // The browser's own prompt for closing the tab or reloading with unsaved edits.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Switching or creating a note replaces the open editor; unsaved edits need an explicit OK.
  const discardOk = async () =>
    !dirty ||
    confirm({ title: 'Discard unsaved changes?', message: 'This note has edits that were not saved. They are lost if you continue.', confirmLabel: 'Discard changes', tone: 'danger' });

  const list = useMemo(() => notes.data ?? [], [notes.data]);
  const selected = list.find((n) => n.id === selectedId) ?? null;
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? list.filter((n) => n.title.toLowerCase().includes(q) || (n.content ?? '').toLowerCase().includes(q)) : list;
  }, [list, search]);

  const newNote = async () => {
    if (!(await discardOk())) return;
    const r = await createMutate();
    if (r.ok) {
      opened.current = true;
      selectNote(r.data);
    }
  };

  const save = async () => {
    if (!selected) return;
    const r = await updateMutate({ id: selected.id, title: title.trim() || 'Untitled', content, courseId, createdDate: selected.created_date ?? localIso() });
    // On failure the edits stay in the editor so the user can retry without retyping.
    if (r.ok) setDirty(false);
  };

  const deleteNote = async () => {
    if (!selected) return;
    const ok = await confirm({ title: `Delete “${selected.title}”?`, message: 'The note is removed for good.', confirmLabel: 'Delete note', tone: 'danger' });
    if (!ok || !(await removeMutate(selected)).ok) return;
    setSelectedId(null);
    setTitle('');
    setContent('');
    setCourseId(0);
    setDirty(false);
  };

  usePageActions(
    <Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} loading={create.isPending} onClick={() => void newNote()}>New note</Button>,
  );

  const saveState: SaveState = update.isPending ? 'saving' : update.error && dirty ? 'error' : dirty ? 'dirty' : 'saved';
  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setDirty(true);
  };

  return (
    <PageState
      request={notes}
      what="notes"
      empty={{
        title: 'No notes yet',
        description: 'Quick notes open in an editor with a markdown preview. They are separate from the documents in the Library.',
        action: <Button variant="primary" leadingIcon={<Plus size={16} aria-hidden="true" />} onClick={() => void newNote()}>New note</Button>,
      }}
    >
      {() => (
        <div className="sb-notes">
          <div className="sb-notes-side">
            <SearchInput aria-label="Search notes" placeholder="Search notes…" value={search} onValueChange={setSearch} />
            {filtered.length === 0 ? (
              <p className="sb-hint" role="status">No notes match “{search}”.</p>
            ) : (
              <ul className="sb-notes-list" aria-label="Notes">
                {filtered.map((n) => (
                  <li key={n.id}>
                    <button
                      type="button"
                      className="sb-note-item"
                      aria-current={n.id === selectedId ? 'true' : undefined}
                      onClick={async () => {
                        if (n.id === selectedId || (await discardOk())) selectNote(n);
                      }}
                    >
                      <span className="sb-note-title">{n.pinned && <Badge tone="info" icon={false}>Pinned</Badge>} {n.title}</span>
                      <span className="sb-note-snippet">{(n.content ?? '').slice(0, 60) || 'Empty note'}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="sb-panel sb-editor">
            {selected === null ? (
              <EmptyState title="Select a note or create one" description="Your notes open here with a markdown preview." />
            ) : (
              <>
                <div className="sb-editor-bar">
                  <div className="sb-grow">
                    <Field label="Note title" hideLabel>
                      <Input placeholder="Note title" value={title} onChange={(e) => edit(setTitle)(e.target.value)} />
                    </Field>
                  </div>
                  <Field label="Course" hideLabel>
                    <Select value={courseId} onChange={(e) => edit(setCourseId)(Number(e.target.value))}>
                      <option value={0}>No course</option>
                      {(courses.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
                    </Select>
                  </Field>
                </div>

                <div className="sb-editor-bar">
                  <Button size="sm" variant="ghost" aria-pressed={selected.pinned} loading={pin.isPending} onClick={() => void pinMutate(selected)}>{selected.pinned ? 'Unpin' : 'Pin'}</Button>
                  <Button size="sm" variant="ghost" onClick={() => void deleteNote()}>Delete</Button>
                  <span className="sb-right sb-save-status" role="status" aria-live="polite">
                    {saveState === 'saved' && 'All changes saved'}
                    {saveState === 'dirty' && 'Unsaved changes'}
                    {saveState === 'saving' && 'Saving…'}
                  </span>
                  <Button variant="primary" loading={update.isPending} disabled={!dirty} onClick={() => void save()}>Save</Button>
                </div>
                {saveState === 'error' && (
                  <p role="alert" className="sb-error-text">Save failed. Your changes are still here; try again.</p>
                )}

                <Tabs label="Editor mode" items={MODES} value={mode} onChange={(id) => setMode(id as 'edit' | 'preview')}>
                  <TabPanel id="edit" className="sb-tabpanel">
                    <Textarea
                      aria-label="Note content"
                      className="sb-editor-text"
                      rows={14}
                      value={content}
                      onChange={(e) => edit(setContent)(e.target.value)}
                      placeholder="Write your note… supports **bold**, *italic*, `code`, # headings and - lists"
                    />
                  </TabPanel>
                  <TabPanel id="preview" className="sb-tabpanel">
                    {content.trim() ? <div className="sb-md" dangerouslySetInnerHTML={{ __html: renderMarkdown(content) }} /> : <p className="sb-hint">Nothing to preview yet.</p>}
                  </TabPanel>
                </Tabs>
              </>
            )}
          </div>
        </div>
      )}
    </PageState>
  );
};
