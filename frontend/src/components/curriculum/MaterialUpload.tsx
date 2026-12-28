import { useRef, useState, type DragEvent } from 'react';
import { invalidate } from '../../data/cache';
import { useRequest } from '../../data/useRequest';
import { errorText } from '../../data/errors';
import { Button, Field, LoadingState, Select } from '../../design/ui';
import { endpoints } from '../../services/api';
import { useToast } from '../../hooks/useToast';
import './curriculum.css';

const ACCEPTED = ['pdf', 'docx', 'txt', 'md'];
const MAX_MB = 10;
const LINK_LABEL = 'Link to my course (optional)';

interface MaterialUploadProps {
  unitId: number;
  /** Subject owning this unit: lets the uploader link a personal course. */
  subjectId?: number | null;
  onUploaded: () => void;
}

/** Drag-drop / button upload with client-side validation, plus an optional personal-course link. */
export const MaterialUpload = ({ unitId, subjectId, onUploaded }: MaterialUploadProps) => {
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [linking, setLinking] = useState(false);
  // null = untouched: show the course already linked to this subject.
  const [choice, setChoice] = useState<number | '' | null>(null);
  const coursesReq = useRequest(['courses'], () => endpoints.courses.list(), { enabled: !!subjectId });
  const courses = coursesReq.data ?? [];
  const linked = courses.find((c) => c.curriculum_subject_id === subjectId);
  const selected = choice ?? linked?.id ?? '';

  // The PUT replaces the whole course, so send the stored copy fetched now (not the mount-time
  // snapshot) with only the link changed.
  const putCourseLink = async (id: number, link: number | null) => {
    try {
      const fresh = await endpoints.courses.get(id);
      await endpoints.courses.update(id, { ...fresh, curriculum_subject_id: link });
    } finally {
      invalidate(['courses']);
    }
  };

  const linkCourse = async (courseId: number | '') => {
    if (!subjectId || linking) return;
    setLinking(true);
    try {
      if (courseId === '') {
        if (linked) {
          await putCourseLink(linked.id, null);
          toast('Unlinked from course', 'success');
        }
        return;
      }
      if (!courses.some((c) => c.id === courseId)) return;
      await putCourseLink(courseId, subjectId);
      toast('Linked to course', 'success');
    } catch (e) {
      toast(`Could not update course link: ${errorText(e)}`, 'error');
      setChoice(null);
    } finally {
      setLinking(false);
    }
  };

  const validate = (file: File): string | null => {
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (!ACCEPTED.includes(ext)) return `Unsupported file type. Allowed: ${ACCEPTED.join(', ')}`;
    if (file.size > MAX_MB * 1024 * 1024) return `File too large (max ${MAX_MB} MB)`;
    return null;
  };

  const upload = async (file: File) => {
    const problem = validate(file);
    if (problem) {
      toast(problem, 'warning');
      return;
    }
    setUploading(true);
    try {
      await endpoints.materials.upload(unitId, file);
      toast('Material uploaded', 'success');
      onUploaded();
    } catch (e) {
      toast(e instanceof Error ? e.message.replace('API ', '') : 'Upload failed', 'error');
    } finally {
      setUploading(false);
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file && !uploading) void upload(file);
  };

  return (
    <div className="sj-upload">
      <div
        className={`sj-drop sj-drop-compact${dragging ? ' is-over' : ''}`}
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        {uploading ? (
          <LoadingState compact label="Uploading…" />
        ) : (
          <>
            <p className="sj-drop-title">Drop a file here</p>
            <p className="sj-drop-hint">PDF, DOCX, TXT or MD, up to {MAX_MB} MB</p>
          </>
        )}
        <Button disabled={uploading} onClick={() => inputRef.current?.click()}>Choose file</Button>
        <input
          ref={inputRef}
          className="sj-hidden-input"
          type="file"
          accept={ACCEPTED.map((x) => `.${x}`).join(',')}
          aria-label="Upload a material file"
          tabIndex={-1}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void upload(file);
            e.target.value = '';
          }}
        />
      </div>

      {subjectId && !uploading && courses.length > 0 && (
        <Field label={LINK_LABEL}>
          <Select
            value={selected}
            disabled={linking}
            onChange={(e) => {
              const id = e.target.value ? Number(e.target.value) : '';
              setChoice(id);
              void linkCourse(id);
            }}
          >
            <option value="">{linking ? 'Updating…' : 'None'}</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>{c.title}{c.curriculum_subject_id === subjectId ? ' (linked)' : ''}</option>
            ))}
          </Select>
        </Field>
      )}
    </div>
  );
};
