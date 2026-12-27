// Shared helpers for tests that read the design token CSS files (vitest turns CSS imports into empty strings).
// @ts-expect-error the app tsconfig has no Node types; this only runs under Node.
import { readFileSync } from 'node:fs';

export type Tokens = Record<string, string>;
export type Mode = 'light' | 'dark';

export const readCss = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8') as string;
export const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Top-level `selector { --token: value; }` blocks (token blocks never nest). */
export const tokenBlocks = (css: string): [string, Tokens][] =>
  [...stripComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => [
    sel.split(';').pop()!.trim(),
    Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()])),
  ]);

export const ACCENT_IDS = ['indigo', 'blue', 'teal', 'green', 'rose', 'amber'] as const;

/** Parts of a (possibly comma separated) selector that match `:root[...]` attributes for a given state. */
const matches = (selector: string, mode: Mode, accent: string): number => {
  let best = -1;
  for (const part of selector.split(',').map((p) => p.trim())) {
    const m = part.match(/^(:root)?((?:\[[^\]]+\])*)$/);
    if (!m || (!m[1] && !m[2])) continue;
    const attrs = [...m[2].matchAll(/\[data-([\w-]+)='([\w-]+)'\]/g)];
    let ok = true;
    for (const [, k, v] of attrs) {
      if (k === 'theme' && v !== mode) ok = false;
      else if (k === 'accent' && v !== accent) ok = false;
      else if (k !== 'theme' && k !== 'accent') ok = false;
    }
    // real specificity: :root and each attribute selector count as one class-level selector
    if (ok) best = Math.max(best, attrs.length + (m[1] ? 1 : 0));
  }
  return best;
};

/** Effective --ds-* tokens for a mode + accent, applying the cascade (specificity, then source order). */
export const designTokens = (css: string, mode: Mode, accent: string = 'indigo'): Tokens => {
  const applicable = tokenBlocks(css)
    .map(([sel, t], order) => ({ spec: matches(sel, mode, accent), order, t }))
    .filter((b) => b.spec >= 0)
    .sort((a, b) => a.spec - b.spec || a.order - b.order);
  return Object.assign({}, ...applicable.map((b) => b.t));
};

const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export const hexToRgb = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
export const luminance = (rgb: number[]): number => {
  const [r, g, b] = rgb.map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(hexToRgb(a)), luminance(hexToRgb(b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** Resolve `var(--x)` chains inside a token map (one value). */
export const resolveVar = (t: Tokens, value: string, depth = 0): string => {
  const m = value.match(/^var\((--[\w-]+)\)$/);
  return m && depth < 8 && t[m[1]] ? resolveVar(t, t[m[1]], depth + 1) : value;
};

/** Legacy variable names (compat.css) resolved to hex for a mode, e.g. legacyTokens('light')['--bg-card']. */
export const legacyTokens = (mode: Mode, accent: string = 'indigo'): Tokens => {
  const ds = designTokens(readCss('../design/tokens.css'), mode, accent);
  const compat = tokenBlocks(readCss('../design/compat.css')).find(([sel]) => sel === ':root')![1];
  const all = { ...ds, ...compat };
  return Object.fromEntries(Object.entries(compat).map(([k, v]) => [k, resolveVar(all, v)]));
};
