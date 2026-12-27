import { endpoints, type KbExamReadiness } from '../services/api';
import { useRequest } from '../data/useRequest';

/**
 * Exam readiness for the Overview card (P6-27 contract, P7 placement).
 *
 * Picks the first subject that has topics (the mastery overview lists topics
 * with their subject id). Any failure, including a missing route on an older
 * backend, reports ``error``; a response with no strong, weak or prerequisite
 * bucket reports ``empty``. Both hide the card and show a short notice.
 */
export type ExamReadinessStatus = 'loading' | 'ok' | 'empty' | 'error';

export interface ExamReadinessState {
  status: ExamReadinessStatus;
  data: KbExamReadiness | null;
  reload: () => void;
}

/** null = nothing usable to show (no subject with topics, or only empty buckets). */
const fetchReadiness = async (): Promise<KbExamReadiness | null> => {
  const overview = await endpoints.kb.mastery.overview();
  const subjectId = overview.items.find((t) => t.subject_id != null)?.subject_id ?? null;
  if (subjectId == null) return null;
  const res = await endpoints.kb.examReadiness.get(subjectId);
  const b = res.buckets;
  return b.strong.length + b.weak.length + b.prerequisite_gaps.length > 0 ? res : null;
};

export const useExamReadiness = (): ExamReadinessState => {
  const req = useRequest<KbExamReadiness | null>(['exam-readiness'], () => fetchReadiness());
  const status: ExamReadinessStatus = req.isFetching
    ? 'loading'
    : req.error ? 'error'
      : req.data === undefined ? 'loading'
        : req.data === null ? 'empty' : 'ok';
  return { status, data: req.data ?? null, reload: req.reload };
};
