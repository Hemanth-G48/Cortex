import type { ApiError } from '../../../data/errors';

/**
 * The sentence to show inline for a failed call. A plain Error (not an HTTP/transport failure) keeps its own text;
 * an ApiError shows the server's message or the friendly transport sentence, never `API 500: ...`.
 */
export const inlineError = (e: ApiError): string => (e.method === 'UNKNOWN' ? e.message : e.userMessage);

export const pct = (n: number): number => Math.round(n);

export const clock = (secs: number): string => {
  const s = Math.max(0, Math.floor(secs));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
export const letterOf = (i: number): string => LETTERS[i] ?? String(i + 1);
