import type { ApiError } from '../../data/errors';

/**
 * Text for an inline alert. An ApiError shows the server's message or the friendly transport sentence,
 * never `API 500: ...`; a plain Error (not from the API client) keeps its own message.
 */
export const inlineError = (e: ApiError): string => (e.method === 'UNKNOWN' ? e.message : e.userMessage);

export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export const fmtMinutes = (m: number): string => {
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${h}h ${rem}m` : `${h}h`;
};

/** A 0-1 ratio as a whole percent. */
export const pctOf = (ratio: number): number => Math.round(ratio * 100);

export const formatTime = (iso?: string | null): string => {
  if (!iso) return 'never';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'unknown' : d.toLocaleString();
};

const parse = (iso: string) => new Date(`${iso}T00:00:00`);

/** ISO date of the Monday of the week that holds `iso` (the app's weeks start on Monday). */
export const mondayKey = (iso: string): string => {
  const d = parse(iso);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Index of the weekday, Monday = 0. */
export const weekdayIndex = (iso: string): number => (parse(iso).getDay() + 6) % 7;

export const shortDate = (iso: string): string => parse(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
