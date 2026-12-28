import { useNavigate } from 'react-router-dom';
import { Button, SectionHeader } from '../../design/ui';
import { useMutation } from '../../data/useMutation';
import { endpoints } from '../../services/api';
import './secondBrain.css';

interface Props {
  documentId: number;
  /** Note title, so the Tutor banner can name the note without an extra request. */
  title?: string;
  onFlash: (msg: string) => void;
}

export const NoteActions = ({ documentId, title, onFlash }: Props) => {
  const navigate = useNavigate();

  const quiz = useMutation(() => endpoints.kb.quizzes.generate(documentId, 8, 'medium'), { error: 'Quiz failed' });
  const cards = useMutation(() => endpoints.kb.flashcards.generate(documentId), {
    success: (res) =>
      res.generated > 0
        ? `${res.generated} card candidate${res.generated === 1 ? '' : 's'} queued for review`
        : 'No new cards: everything was already covered (or the note has no concepts)',
    error: 'Cards failed',
  });
  const busy = quiz.isPending || cards.isPending;

  const makeQuiz = async () => {
    const r = await quiz.mutate();
    if (!r.ok) return;
    onFlash(`Quiz #${r.data.id} generated from this note`);
    navigate(`/practice?tab=quiz&id=${r.data.id}`);
  };

  return (
    <section className="sb-stack-tight" aria-label="Study actions">
      <SectionHeader level={3} title="Study from this note" description="Turn this note into study material (budget-capped AI generation)." />
      <div className="sb-row">
        <Button size="sm" variant="primary" loading={quiz.isPending} disabled={busy} onClick={() => void makeQuiz()}>{quiz.isPending ? 'Generating…' : 'Generate quiz'}</Button>
        <Button size="sm" loading={cards.isPending} disabled={busy} onClick={() => void cards.mutate()}>{cards.isPending ? 'Generating…' : 'Generate flashcards'}</Button>
        <Button size="sm" variant="ghost" onClick={() => navigate('/practice?tab=review')}>Review queue</Button>
        {/* W5-3: open the Tutor limited to this note. */}
        <Button size="sm" variant="ghost" onClick={() => navigate('/tutor', { state: { documentId, documentTitle: title } })}>Ask Tutor about this note</Button>
      </div>
    </section>
  );
};
