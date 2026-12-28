import { Link } from 'react-router-dom';
import { PageState } from '../app/PageState';
import { useMutation } from '../data/useMutation';
import { useRequest } from '../data/useRequest';
import { Button, Skeleton } from '../design/ui';
import { Check, X } from '../design/icons';
import '../components/shared/practice/practice.css';
import { endpoints, type KbFlashcardCandidate } from '../services/api';

const queueKey = ['flashcards', 'candidates'] as const;

/**
 * Review queue: flashcards the AI proposed from your notes. Approve the good ones into the "From notes" deck.
 * (The Flashcards tab is where you study decks; this is where proposed cards wait for a yes or no.)
 */
export const FlashcardReview = () => {
  const queue = useRequest<KbFlashcardCandidate[]>([...queueKey], async () => (await endpoints.kb.flashcards.candidates('pending')).items);
  const review = useMutation(
    (v: { approve: number[]; reject: number[] }) => endpoints.kb.flashcards.review(v),
    {
      invalidate: [[...queueKey], ['flashcards', 'decks']],
      success: (res) =>
        res.approved > 0
          ? `${res.approved} card${res.approved === 1 ? '' : 's'} added to the “From notes” deck`
          : `${res.rejected} card${res.rejected === 1 ? '' : 's'} rejected`,
      error: 'Review failed',
    },
  );

  return (
    <div className="pr">
      <p className="pr-intro">
        Cards AI proposed from your notes. Approve the ones worth keeping and they join the “From notes” deck in the
        Flashcards tab, where you study them. Rejected cards are dropped.
      </p>
      <PageState
        request={queue}
        what="candidates"
        skeleton={<div className="pr-list"><Skeleton height="4.5rem" /><Skeleton height="4.5rem" /></div>}
        empty={{
          title: 'Nothing to review',
          description: 'Candidates appear here when you generate flashcards from a vault document. Approved cards land in the “From notes” deck.',
          action: <Link className="pr-link" to="/knowledge-base">Open Second Brain</Link>,
        }}
      >
        {(items) => (
          <ul className="pr-list">
            {items.map((c) => (
              <li key={c.id} className="pr-card pr-candidate">
                <div className="pr-candidate-body">
                  <p className="pr-q-text">{c.question}</p>
                  <p className="pr-answer">{c.answer}</p>
                  {c.document_title && (
                    <p className="pr-source">
                      {c.document_title}
                      {c.source_chunk_id ? ` · chunk #${c.source_chunk_id}` : ''}
                    </p>
                  )}
                </div>
                <div className="pr-candidate-actions">
                  <Button variant="primary" size="sm" leadingIcon={<Check size={16} />} disabled={review.isPending} onClick={() => void review.mutate({ approve: [c.id], reject: [] })}>Approve</Button>
                  <Button variant="ghost" size="sm" leadingIcon={<X size={16} />} disabled={review.isPending} onClick={() => void review.mutate({ approve: [], reject: [c.id] })}>Reject</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </PageState>
    </div>
  );
};

export default FlashcardReview;
