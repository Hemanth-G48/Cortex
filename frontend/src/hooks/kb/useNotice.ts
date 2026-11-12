import { useCallback, useEffect, useRef, useState } from 'react';

const NOTICE_MS = 3500;

/** Text for a failed request, whatever was thrown. */
export const errorMessage = (e: unknown): string =>
  e instanceof Error && e.message ? e.message : 'Request failed';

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

export type Flash = (message: string) => void;

/** A transient status message. A new message replaces the current one. */
export function useNotice(): { notice: string | null; flash: Flash } {
  const [notice, setNotice] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  const flash = useCallback((message: string) => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    setNotice(message);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setNotice(null);
    }, NOTICE_MS);
  }, []);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  return { notice, flash };
}
