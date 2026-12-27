import { REDIRECTS } from './nav';

/** Every legacy path and where it goes (data lives in nav.ts; one test walks it). */
export const redirects = REDIRECTS;
export const redirectTarget = (from: string): string | undefined => REDIRECTS.find((r) => r.from === from)?.to;

/**
 * The target's own params (`tab`, `view`) win;
 * every other incoming param (`?q=`) and the hash are carried over, so
 * `/vault-search?q=foo` lands on `/knowledge-base?tab=search&q=foo`.
 */
export function mergeTarget(target: string, search: string, hash: string): string {
  const [path, query = ''] = target.split('?');
  const params = new URLSearchParams(query);
  new URLSearchParams(search).forEach((v, k) => { if (!params.has(k)) params.append(k, v); });
  const qs = params.toString();
  return `${path}${qs ? `?${qs}` : ''}${hash}`;
}

