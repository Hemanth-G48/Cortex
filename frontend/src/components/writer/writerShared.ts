import type { KbDocument } from '../../services/api';
import type {
  WriterEditPreset,
  WriterHunk,
  WriterLength,
  WriterLengthOption,
  WriterPurposeOption,
} from '../../services/api/types/writer';

// Fallbacks keep the form usable if GET /api/writer/options is unreachable;
// the server mapping is authoritative whenever it responds.
export const FALLBACK_PURPOSES: WriterPurposeOption[] = [
  { key: 'study_notes', label: 'Study notes', description: 'Structured notes to study from.' },
  { key: 'summary', label: 'Summary', description: 'A concise summary of the main points.' },
  { key: 'report', label: 'Report', description: 'A formal report organised by theme.' },
  { key: 'essay', label: 'Essay', description: 'A reasoned essay with an argument.' },
  { key: 'technical_documentation', label: 'Technical documentation', description: 'Precise technical documentation.' },
  { key: 'project_documentation', label: 'Project documentation', description: 'Objectives, scope and decisions.' },
  { key: 'revision_material', label: 'Revision material', description: 'Exam-focused revision notes.' },
];

export const FALLBACK_LENGTHS: WriterLengthOption[] = [
  { key: 'short', label: 'Short', description: 'A focused brief document.', min_words: 250, max_words: 400 },
  { key: 'medium', label: 'Medium', description: 'A standard-length document.', min_words: 700, max_words: 1100 },
  { key: 'long', label: 'Long', description: 'A thorough, long-form document.', min_words: 1500, max_words: 2200 },
];

export const FALLBACK_EDIT_PRESETS: WriterEditPreset[] = [
  { key: 'clarity', label: 'Clarity', description: 'Improve clarity and flow without changing meaning or facts.' },
  { key: 'grammar', label: 'Grammar', description: 'Fix grammar, spelling and punctuation.' },
  { key: 'shorten', label: 'Shorten', description: 'Make the text more concise without dropping facts or citations.' },
  { key: 'expand', label: 'Expand', description: 'Elaborate on existing points without inventing facts.' },
  { key: 'simplify', label: 'Simplify', description: 'Use simpler words and shorter sentences.' },
  { key: 'structure', label: 'Structure', description: 'Improve organisation, headings and ordering.' },
  { key: 'tone', label: 'Tone', description: 'Make the tone consistent and appropriate.' },
  { key: 'technical_precision', label: 'Technical precision', description: 'Use precise terminology and exact definitions.' },
];

export const noteTitle = (doc: KbDocument): string => doc.title || doc.path_rel || `Note ${doc.id}`;

export const DEFAULT_LENGTH: WriterLength = 'medium';

export const DRAFTS_KEY = ['writer', 'drafts'] as const;
export const REVISIONS_KEY = ['writer', 'revisions'] as const;

export const hunkRangeLabel = (hunk: WriterHunk): string => {
  if (hunk.old_start_line > hunk.old_end_line) return `insert at line ${hunk.old_start_line}`;
  if (hunk.old_start_line === hunk.old_end_line) return `line ${hunk.old_start_line}`;
  return `lines ${hunk.old_start_line}-${hunk.old_end_line}`;
};

export const isWriterLength = (value: string): value is WriterLength =>
  value === 'short' || value === 'medium' || value === 'long';

export const newRequestId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2)}`;
};

const safeFilename = (title: string): string =>
  title.replace(/[^A-Za-z0-9._ -]+/g, '_').replace(/^[ ._]+|[ ._]+$/g, '').slice(0, 80) || 'draft';

const buildMarkdown = (title: string, content: string): string => {
  if (content.trimStart().startsWith('#')) {
    return content.endsWith('\n') ? content : `${content}\n`;
  }
  return `# ${title}\n\n${content}`.trimEnd() + '\n';
};

export const downloadMarkdown = (title: string, content: string): void => {
  const text = buildMarkdown(title, content);
  const filename = `${safeFilename(title)}.md`;
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  const link = document.createElement('a');
  link.download = filename;
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const url = URL.createObjectURL(blob);
    link.href = url;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  } else {
    link.href = `data:text/markdown;charset=utf-8,${encodeURIComponent(text)}`;
    link.click();
  }
};

// The server words its 409s in prose; these phrases are the only way to tell a stale proposal from a
// missing attribution acknowledgement (backend/app/routers/writer.py, services/writer_edit.py).
export const STALE_DETAIL = /changed since you loaded|already applied|was rejected|no longer matches|integrity check/i;
export const ATTRIBUTION_DETAIL = /source attribution|acknowledge_attribution_removal/i;
