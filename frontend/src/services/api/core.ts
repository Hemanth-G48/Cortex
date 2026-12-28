import { ApiError, type FieldError } from '../../data/errors';

export const BASE = '/api';

/** Default request timeout; AI endpoints get the long one (FRONTEND_ARCHITECTURE 6.2). */
export const TIMEOUT_MS = 20_000;
export const AI_TIMEOUT_MS = 120_000;
// LLM-backed routes outside /ai/ (CR-E2-2, CR-F2-1): syllabus parse, book analysis, Writer generate/edit.
const AI_PATH = /^\/(ai\/|kb\/tutor\/|kb\/agents\/run(\?|$)|subjects\/import(-file)?(\?|$)|kb\/books\/\d+\/(topics\/\d+\/)?analyze|writer\/drafts(\/\d+\/edits)?(\?|$)|books\/upload|assignments\/\d+\/attachment)/;

export const timeoutFor = (path: string): number => (AI_PATH.test(path) ? AI_TIMEOUT_MS : TIMEOUT_MS);

function parseDetail(body: { detail?: unknown; error?: unknown; message?: unknown } | null): {
  detail: string | null;
  fields: FieldError[];
} {
  const raw = body?.detail ?? body?.error ?? body?.message;
  if (typeof raw === 'string') return { detail: raw, fields: [] };
  if (Array.isArray(raw) && raw.length > 0) {
    const first = raw[0] as { msg?: string } | undefined;
    return { detail: first?.msg ?? JSON.stringify(raw), fields: raw as FieldError[] };
  }
  // {"detail": {"error": "File too large"}} (upload routes)
  if (raw && typeof raw === 'object' && typeof (raw as { error?: unknown }).error === 'string') return { detail: (raw as { error: string }).error, fields: [] };
  if (raw !== undefined && raw !== null) return { detail: JSON.stringify(raw), fields: [] };
  return { detail: null, fields: [] };
}

async function _request<T>(path: string, opts?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(opts?.headers as Record<string, string> || {}) };
  // A FormData body needs the browser's multipart boundary: no JSON content type.
  if (opts?.body instanceof FormData) delete headers['Content-Type'];
  const method = (opts?.method ?? 'GET').toUpperCase();

  // One controller carries both the caller's signal and the timeout.
  const controller = new AbortController();
  const outer = opts?.signal;
  const onOuterAbort = () => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener('abort', onOuterAbort, { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutFor(path));

  try {
    let res: Response;
    try {
      res = await fetch(`${BASE}${path}`, { headers, ...opts, signal: controller.signal });
    } catch (e) {
      if (timedOut) {
        throw new ApiError({ kind: 'timeout', method, message: `API timeout: ${method} ${path}` });
      }
      if (outer?.aborted || (e instanceof DOMException && e.name === 'AbortError')) {
        throw new ApiError({ kind: 'aborted', method, message: 'Request aborted' });
      }
      throw new ApiError({ kind: 'network', method, message: e instanceof Error ? e.message : String(e) });
    }
    if (!res.ok) {
      let parsed: { detail: string | null; fields: FieldError[] } = { detail: null, fields: [] };
      try {
        parsed = parseDetail((await res.json()) as { detail?: unknown; error?: unknown; message?: unknown });
      } catch {
        // non-JSON error body — fall back to the status text
      }
      throw new ApiError({
        kind: 'http',
        status: res.status,
        method,
        detail: parsed.detail,
        fields: parsed.fields,
        message: parsed.detail ? `API ${res.status}: ${parsed.detail}` : `API ${res.status}: ${res.statusText}`,
      });
    }
    return res.json();
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onOuterAbort);
  }
}

// The raw request helper, for endpoint modules (``api/endpoints/*``) that
// need more control than the ``api`` convenience object.
export const request = _request;

export interface RequestOptions {
  signal?: AbortSignal;
}

export const api = {
  get: <T>(path: string, o?: RequestOptions) => _request<T>(path, o),
  post: <T>(path: string, data?: unknown, o?: RequestOptions) =>
    _request<T>(path, { ...o, method: 'POST', body: data !== undefined && data !== null ? JSON.stringify(data) : undefined }),
  put: <T>(path: string, data: unknown, o?: RequestOptions) =>
    _request<T>(path, { ...o, method: 'PUT', body: JSON.stringify(data) }),
  patch: <T>(path: string, data?: unknown, o?: RequestOptions) =>
    _request<T>(path, { ...o, method: 'PATCH', body: data !== undefined && data !== null ? JSON.stringify(data) : undefined }),
  del: <T>(path: string, o?: RequestOptions) => _request<T>(path, { ...o, method: 'DELETE' }),
};

/**
 * Download a backend file as a browser download. The application is
 * single-user and tokenless, so no Authorization header is attached.
 */
export async function downloadAsFile(
  url: string,
  filename: string,
  method: 'GET' | 'POST' = 'GET',
): Promise<void> {
  const res = await fetch(url, { method });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
