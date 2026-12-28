import { useCallback, useState } from 'react';
import { useMutation } from '../data/useMutation';
import { endpoints } from '../services/api';
import type { Quiz, QuizAttemptResult } from '../services/api';

export type QuizPhase = 'idle' | 'generating' | 'answering' | 'submitting' | 'result';

interface UseQuizReturn {
  phase: QuizPhase;
  quiz: Quiz | null;
  result: QuizAttemptResult | null;
  /** Message of the last failed generate/submit (also toasted with a Retry), or ''. */
  error: string;
  generate: (unitId: number, difficulty: string, numQuestions?: number) => Promise<void>;
  submit: (answers: (number | null)[]) => Promise<QuizAttemptResult | null>;
  reset: () => void;
}

/** Orchestrates quiz generation, answering and scoring. Both calls go through useMutation (toast with the server message and Retry). */
export const useQuiz = (): UseQuizReturn => {
  const [phase, setPhase] = useState<QuizPhase>('idle');
  const [quiz, setQuiz] = useState<Quiz | null>(null);
  const [result, setResult] = useState<QuizAttemptResult | null>(null);
  const [error, setError] = useState('');

  const gen = useMutation(
    (v: { unitId: number; difficulty: string; numQuestions: number }) => endpoints.quizzes.generate(v.unitId, v.numQuestions, v.difficulty),
    { success: (q) => `Quiz ready: ${q.questions.length} questions`, error: "Couldn't generate the quiz" },
  );
  const att = useMutation(
    (v: { quizId: number; answers: (number | null)[] }) => endpoints.quizzes.attempt(v.quizId, v.answers),
    { error: "Couldn't submit the quiz" },
  );

  const generate = useCallback(async (unitId: number, difficulty: string, numQuestions = 10) => {
    setPhase('generating');
    setError('');
    setResult(null);
    const r = await gen.mutate({ unitId, difficulty, numQuestions });
    if (r.ok) {
      setQuiz(r.data);
      setPhase('answering');
    } else {
      setError(r.error.userMessage);
      setPhase('idle');
    }
  }, [gen]);

  const submit = useCallback(async (answers: (number | null)[]): Promise<QuizAttemptResult | null> => {
    if (!quiz) return null;
    setPhase('submitting');
    setError('');
    const r = await att.mutate({ quizId: quiz.id, answers });
    if (r.ok) {
      setResult(r.data);
      setPhase('result');
      return r.data;
    }
    setError(r.error.userMessage);
    setPhase('answering');
    return null;
  }, [quiz, att]);

  const reset = useCallback(() => {
    setPhase('idle');
    setQuiz(null);
    setResult(null);
    setError('');
  }, []);

  return { phase, quiz, result, error, generate, submit, reset };
};
