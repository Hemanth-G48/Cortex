import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { SectionHeader } from '../../design/ui';
import { useGapNote } from '../../hooks/useGapNote';
import { GapCard, GapPathPhaseView, LevelBadge } from '../kb/GapAnalysisComponents';
import type { GapAnalysisResponse, GapCoverage, GapItem, GapPathPhase } from '../../services/api';
import './courses.css';

/** The actionable gap engine's payload; a course and a folder return the same shape. */
export interface GapSource {
  summary?: GapAnalysisResponse['summary'] | null;
  strengths?: GapItem[];
  gaps?: GapItem[];
  path?: GapPathPhase[];
  next?: GapItem | null;
  domain?: string | null;
  coverage?: GapCoverage;
  document_count: number;
}

interface Props {
  gaps: GapSource;
  /** Name a drafted capture note is filed under (the course or folder title). */
  scope: string;
  /** "subject" or "folder": the noun in the document count line. */
  noun: string;
}

/** Summary, learn-next, strengths, ranked gaps and the learning path. Drafting a note jumps to it in Second Brain. */
export const GapReport = ({ gaps, scope, noun }: Props) => {
  const navigate = useNavigate();
  const { noteBusy, noteError, createNote } = useGapNote();
  const [openGap, setOpenGap] = useState<string | null>(null);
  const openDoc = (id: number) => navigate(`/knowledge-base?doc=${id}`);
  const ranked = (gaps.gaps ?? []).filter((g) => g.name !== gaps.next?.name);

  return (
    <div className="crs-gap">
      {noteError && <p role="alert" className="crs-form-error">Could not create the note: {noteError}</p>}
      <div className="crs-gap-summary">
        <p className="crs-gap-text">{gaps.summary?.text ?? 'Gap analysis complete.'}</p>
        <p className="crs-gap-meta">
          {gaps.domain && <span>{gaps.domain}</span>}
          {gaps.summary?.priorities && gaps.summary.priorities.length > 0 && <span>Top priorities: {gaps.summary.priorities.join(', ')}</span>}
          <span>Based on {gaps.document_count} {noun === 'folder' ? 'document(s) in this folder' : 'Second Brain document(s)'}.</span>
        </p>
      </div>

      {gaps.next && (
        <section className="crs-gap-block">
          <SectionHeader level={3} title="Learn this next" description="The single highest-value concept to study right now." />
          <GapCard gap={gaps.next} open onToggle={() => {}} onOpenDoc={openDoc} onCreateNote={(g) => void createNote(g, scope)} noteBusy={noteBusy === gaps.next.name} />
        </section>
      )}

      <section className="crs-gap-block">
        <SectionHeader level={3} title={`Your strengths (${gaps.strengths?.length ?? 0})`} description="Concepts with real evidence of understanding in this area." />
        {gaps.strengths && gaps.strengths.length > 0 ? (
          <ul className="crs-chips">
            {gaps.strengths.map((s) => (
              <li key={s.name} className="crs-chip" title={s.why ?? ''}>{s.name} <LevelBadge level={s.level} /></li>
            ))}
          </ul>
        ) : (
          <p className="crs-hint">No concepts with strong evidence yet. The path below starts from zero.</p>
        )}
      </section>

      <section className="crs-gap-block">
        <SectionHeader level={3} title={`Knowledge gaps (${gaps.gaps?.length ?? 0})`} description="Ranked by importance and how little evidence you have. Open a gap for why it matters, prerequisites, steps and linked notes." />
        <div className="crs-gap-list">
          {ranked.slice(0, 15).map((g) => (
            <GapCard key={g.name} gap={g} open={openGap === g.name} onToggle={() => setOpenGap(openGap === g.name ? null : g.name)} onOpenDoc={openDoc} onCreateNote={(x) => void createNote(x, scope)} noteBusy={noteBusy === g.name} />
          ))}
        </div>
      </section>

      {gaps.path && gaps.path.length > 0 && (
        <section className="crs-gap-block">
          <SectionHeader level={3} title="Recommended learning path" description="Prerequisite-first order. Each step links to the Second Brain documents that mention it and can draft a study note." />
          <GapPathPhaseView phases={gaps.path} onOpenDoc={openDoc} onCreateNote={(item) => void createNote(item, scope)} noteBusy={noteBusy} />
        </section>
      )}

      {gaps.coverage && (
        <p className="crs-hint">
          Evidence coverage: {gaps.coverage.known} of {gaps.coverage.total} target concepts have evidence ({Math.round(gaps.coverage.percent)}%). The gaps and path above tell you what to do next.
        </p>
      )}
    </div>
  );
};
