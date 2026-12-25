/**
 * Local (not UTC) ISO date, YYYY-MM-DD. `toISOString()` is UTC, so in IST
 * mornings it returns the previous day. Used for date defaults and filenames.
 */
export const localIso = (d: Date = new Date()): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
