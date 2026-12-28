import { useCallback } from 'react';
import { errorText } from '../../data/errors';
import { useToast } from '../useToast';

/** User-facing sentence for a failed request, whatever was thrown (never the raw `API 500: …` text). */
export const errorMessage = (e: unknown): string => errorText(e);

/**
 * Run `fn` and return `fallback` if it throws or rejects. For secondary data
 * whose absence should not fail the whole view.
 */
export async function attempt<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

/** Result feedback. `success` is the default; failures pass `'error'` so they are announced as errors. */
export type Flash = (message: string, tone?: 'success' | 'error' | 'info') => void;

/** Feedback through the shared toast region (aria-live), replacing the page's own banner. */
export function useFlash(): Flash {
  const { toast } = useToast();
  return useCallback((message, tone = 'success') => toast(message, tone), [toast]);
}
