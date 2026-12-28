/**
 * Typed API error (FRONTEND_ARCHITECTURE 6.2).
 *
 * `message` keeps the legacy `API <status>: <detail>` text because dozens of
 * pages and tests read it; new code shows `userMessage` (a sentence for people)
 * and branches on `kind` / `status`.
 */
export type ApiErrorKind = 'network' | 'timeout' | 'http' | 'aborted';

export interface FieldError {
  loc: (string | number)[];
  msg: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly kind: ApiErrorKind;
  /** Server-provided detail (FastAPI `detail`), or null. */
  readonly detail: string | null;
  /** Per-field errors of a 422 (`detail[]`), for `Field`. */
  readonly fields: FieldError[];
  /** HTTP method of the failed request; the hook retries GET only. */
  readonly method: string;
  /** A sentence safe to show to the user. */
  readonly userMessage: string;

  constructor(init: {
    kind: ApiErrorKind;
    status?: number;
    detail?: string | null;
    fields?: FieldError[];
    method?: string;
    message: string;
  }) {
    super(init.message);
    this.name = 'ApiError';
    this.kind = init.kind;
    this.status = init.status ?? 0;
    this.detail = init.detail ?? null;
    this.fields = init.fields ?? [];
    this.method = (init.method ?? 'GET').toUpperCase();
    this.userMessage = userMessageFor(this.kind, this.status, this.detail);
  }
}

function userMessageFor(kind: ApiErrorKind, status: number, detail: string | null): string {
  if (kind === 'network') return "Can't reach the server. Check that the backend is running.";
  if (kind === 'timeout') return 'The server took too long to respond.';
  if (kind === 'aborted') return 'The request was cancelled.';
  // 502/503 carry an actionable detail ("AI is turned off", "provider unavailable"): show it like a 4xx (CR-F2-6).
  if (detail && ((status >= 400 && status < 500) || status === 502 || status === 503)) return detail;
  if (status === 404) return 'That item was not found.';
  if (status >= 500) return 'The server hit an error. Try again in a moment.';
  return detail ?? `The request failed (${status}).`;
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;

/** Normalise anything thrown by a fetcher into an ApiError (non-API errors become `network`-like). */
export function toApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e;
  const message = e instanceof Error ? e.message : String(e);
  // method 'UNKNOWN': not a real transport failure, so the hook never retries it.
  return new ApiError({ kind: 'network', method: 'UNKNOWN', message });
}

/** User-facing text for any thrown value. */
export const errorText = (e: unknown): string => toApiError(e).userMessage;
