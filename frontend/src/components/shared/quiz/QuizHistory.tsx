import { useEffect, useRef } from 'react';
import { PageState } from '../../../app/PageState';
import { useRequest } from '../../../data/useRequest';
import { Badge, Skeleton } from '../../../design/ui';
import { endpoints } from '../../../services/api';
import type { QuizHistoryItem } from '../../../services/api';
import '../practice/practice.css';

interface QuizHistoryProps {
  /** Bump to refetch (e.g. after a new attempt is scored). */
  reloadKey?: number;
}

/** Past quiz attempts with score badges (plan Phase 69). */
export const QuizHistory = ({ reloadKey }: QuizHistoryProps) => {
  const history = useRequest<QuizHistoryItem[]>(['quizzes', 'history'], () => endpoints.quizzes.history());
  const first = useRef(true);
  const { reload } = history;
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    reload();
  }, [reloadKey, reload]);

  return (
    <PageState
      request={history}
      what="quiz history"
      skeleton={<div className="pr-list"><Skeleton height="2.5rem" /><Skeleton height="2.5rem" /></div>}
      empty={{ title: 'No quiz attempts yet', description: 'Generate a quiz above — your scores will show here.' }}
    >
      {(items) => (
        <ul className="pr-list">
          {items.map((h) => {
            const pct = h.total_questions ? Math.round(((h.score ?? 0) / h.total_questions) * 100) : null;
            return (
              <li key={h.id} className="pr-row">
                <span className="pr-small pr-grow">
                  Quiz #{h.quiz_id}
                  {h.created_at && <span className="pr-muted"> · {new Date(h.created_at).toLocaleDateString()}</span>}
                </span>
                {pct != null ? (
                  <Badge tone={pct >= 80 ? 'success' : pct >= 50 ? 'warning' : 'danger'}>{h.score}/{h.total_questions} · {pct}%</Badge>
                ) : (
                  <Badge>Incomplete</Badge>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </PageState>
  );
};
