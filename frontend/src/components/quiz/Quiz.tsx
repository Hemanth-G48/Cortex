import { useEffect, useState, type CSSProperties } from 'react';
import { Badge, Button } from '../../design/ui';
import { ChevronLeft, ChevronRight, CircleCheck, CircleX } from '../../design/icons';
import type { Quiz as QuizModel, QuizAttemptResult } from '../../services/api';
import { ChoiceList, letterOf } from '../practice/ChoiceList';
import { Notice } from '../practice/Notice';
import { useDrillKeys } from '../practice/useDrillKeys';
import '../practice/practice.css';

interface QuizProps {
  quiz: QuizModel;
  onSubmit: (answers: (number | null)[]) => Promise<QuizAttemptResult | null>;
  onExit: () => void;
  onRetry?: () => void;
  /** Resume an unfinished run (the Practice hub keeps it across a tab change). */
  resume?: QuizProgress;
  /** Called whenever the learner moves or answers, so the caller can keep the run. */
  onProgress?: (progress: QuizProgress) => void;
}

export interface QuizProgress {
  answers: (number | null)[];
  index: number;
}

const bar = (ratio: number) => ({ '--pr-w': `${ratio * 100}%` }) as CSSProperties;

/** Full quiz flow: question navigation, selection, results with explanations (plan Phase 66). Keys: 1-9 choose, Enter next/submit. */
export const Quiz = ({ quiz, onSubmit, onExit, onRetry, resume, onProgress }: QuizProps) => {
  const [index, setIndex] = useState(resume?.index ?? 0);
  const [answers, setAnswers] = useState<(number | null)[]>(() => resume?.answers ?? quiz.questions.map(() => null));
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<QuizAttemptResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const questions = quiz.questions;
  const total = questions.length;
  const answered = answers.filter((a) => a !== null).length;
  const allAnswered = answered === total;
  const q = questions[index];
  useEffect(() => { if (!result) onProgress?.({ answers, index }); }, [answers, index, result, onProgress]);

  const choose = (oi: number) => setAnswers((prev) => prev.map((a, i) => (i === index ? oi : a)));

  const submit = async () => {
    if (!allAnswered || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const r = await onSubmit(answers);
      if (r) setResult(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not submit this quiz.');
    } finally {
      setSubmitting(false);
    }
  };

  const retry = () => {
    setAnswers(questions.map(() => null));
    setResult(null);
    setIndex(0);
  };

  useDrillKeys({
    enabled: !result && !!q,
    onChoose: (i) => { if (q && i < q.options.length) choose(i); },
    onSubmit: () => {
      if (allAnswered && index === total - 1) void submit();
      else setIndex((i) => Math.min(total - 1, i + 1));
    },
  });

  // ── Results view ──
  if (result) {
    const pct = result.percentage;
    const tone = pct >= 80 ? 'success' : pct >= 50 ? 'warning' : 'danger';
    const verdict = pct >= 80 ? 'Excellent' : pct >= 50 ? 'Good effort' : 'Keep practicing';
    return (
      <div className="pr-card">
        <div className="pr-session-head">
          <div className="pr-grow">
            <p className="pr-card-title">{verdict}</p>
            <p className="pr-small">You scored {result.score} / {result.total}</p>
          </div>
          <Badge tone={tone}><span role="img" aria-label={`Score ${Math.round(pct)} percent`}>{Math.round(pct)}%</span></Badge>
        </div>
        <ol className="pr-list">
          {questions.map((qq, qi) => {
            const item = result.results.find((r) => r.question_index === qi);
            const ok = item?.correct ?? false;
            return (
              <li key={qi} className={`pr-result ${ok ? 'is-correct' : 'is-wrong'}`}>
                <p className="pr-verdict">
                  {ok ? <CircleCheck size={18} aria-hidden="true" /> : <CircleX size={18} aria-hidden="true" />}
                  <span><span className="ds-sr-only">{ok ? 'Correct. ' : 'Incorrect. '}</span>Q{qi + 1}. {qq.question}</span>
                </p>
                {!ok && item && (
                  <p className="pr-small">Correct answer: <strong>{letterOf(item.correct_index)} — {qq.options[item.correct_index]}</strong></p>
                )}
                {item?.explanation && <p className="pr-small pr-muted">{item.explanation}</p>}
                {item?.evidence && <p className="pr-small pr-muted">Source: <q>{item.evidence}</q></p>}
              </li>
            );
          })}
        </ol>
        {!!result.xp_awarded && (
          <Notice tone="info" role="status"><span aria-label={`Earned ${result.xp_awarded} XP`}>+{result.xp_awarded} XP earned for passing</span></Notice>
        )}
        <div className="pr-row">
          <Button onClick={onExit}>Close</Button>
          <Button variant="primary" onClick={retry}>Retake</Button>
          {onRetry && <Button onClick={onRetry}>New questions</Button>}
        </div>
      </div>
    );
  }

  // ── Question view ──
  return (
    <div className="pr-card">
      <div className="pr-session-head">
        <span className="pr-small">Question {index + 1} of {total}</span>
        <span className="pr-small pr-spacer">{answered} / {total} answered</span>
      </div>
      <div className="pr-bar" role="progressbar" aria-label="Quiz progress" aria-valuemin={1} aria-valuemax={total} aria-valuenow={index + 1}>
        <span style={bar((index + 1) / total)} />
      </div>
      <h3 className="pr-q-text is-large">{q.question}</h3>
      <ChoiceList radio options={q.options} selected={answers[index]} onSelect={choose} label="Answer options" />
      {error && <Notice tone="danger" role="alert">{error}</Notice>}
      <div className="pr-row">
        <Button leadingIcon={<ChevronLeft size={16} />} onClick={() => setIndex((i) => Math.max(0, i - 1))} disabled={index === 0}>Previous</Button>
        <Button trailingIcon={<ChevronRight size={16} />} onClick={() => setIndex((i) => Math.min(total - 1, i + 1))} disabled={index === total - 1}>Next</Button>
        <Button variant="primary" className="pr-spacer" onClick={() => void submit()} disabled={!allAnswered || submitting}>{submitting ? 'Submitting…' : 'Submit quiz'}</Button>
      </div>
      {!allAnswered ? (
        <p className="pr-hint">Answer all {total} questions to submit. Keys: <kbd className="pr-kbd">1</kbd>–<kbd className="pr-kbd">{Math.max(q.options.length, 1)}</kbd> choose · <kbd className="pr-kbd">Enter</kbd> next</p>
      ) : (
        <p className="pr-hint">All answered. <kbd className="pr-kbd">Enter</kbd> on the last question submits.</p>
      )}
    </div>
  );
};
