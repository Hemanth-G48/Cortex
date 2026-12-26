import { useCallback, useEffect, useState } from 'react';
import { endpoints, type KbExamReadiness } from '../services/api';

/**
 * Exam readiness for the Dashboard card (P6-27 contract, P7 placement).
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

export const useExamReadiness = (): ExamReadinessState => {
  const [status, setStatus] = useState<ExamReadinessStatus>('loading');
  const [data, setData] = useState<KbExamReadiness | null>(null);

  const load = useCallback(async () => {
    setStatus('loading');
    try {
      const overview = await endpoints.kb.mastery.overview();
      const subjectId = overview.items.find((t) => t.subject_id != null)?.subject_id ?? null;
      if (subjectId == null) {
        setData(null);
        setStatus('empty');
        return;
      }
      const res = await endpoints.kb.examReadiness.get(subjectId);
      const b = res.buckets;
      const usable = b.strong.length + b.weak.length + b.prerequisite_gaps.length > 0;
      setData(usable ? res : null);
      setStatus(usable ? 'ok' : 'empty');
    } catch {
      setData(null);
      setStatus('error');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  return { status, data, reload: () => void load() };
};
