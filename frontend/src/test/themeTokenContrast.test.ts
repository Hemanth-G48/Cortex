import { describe, it, expect } from 'vitest';
// @ts-expect-error the app tsconfig has no Node types; this test only runs under Node.
import { readFileSync } from 'node:fs';

import { legacyTokens } from './cssTokens';

// F-09: text on the accent and success fills must reach WCAG AA 4.5:1, in BOTH themes (Stage B: the legacy
// tokens are aliases of design/tokens.css, resolved here for light and dark). The rule checks read theme.css.
// A variable path keeps Vite from rewriting the URL into an asset.
const rel = '../styles/theme.css';
const css = readFileSync(new URL(rel, import.meta.url), 'utf8') as string;
const modes = ['light', 'dark'] as const;

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};

const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe.each(modes)('theme token contrast (F-09), %s', (mode) => {
  const token = (name: string): string => legacyTokens(mode)[`--${name}`];

  it('on-accent text on the accent fill reaches 4.5:1', () => {
    expect(contrast(token('on-accent'), token('accent'))).toBeGreaterThanOrEqual(4.5);
  });

  it('on-success text on the success fill reaches 4.5:1', () => {
    expect(contrast(token('on-success'), token('success-teal'))).toBeGreaterThanOrEqual(4.5);
  });

  it('the empty-state link uses the text-safe accent on every surface', () => {
    expect(css).toMatch(/\.empty-message a\s*\{[^}]*color:\s*var\(--accent-text\)/);
    for (const surface of ['bg-hover', 'bg-card', 'bg-primary'])
      expect(contrast(token('accent-text'), token(surface)), surface).toBeGreaterThanOrEqual(4.5);
  });

  it('the primary button and completed button use the on-fill tokens', () => {
    expect(css).toMatch(/\.btn-primary\s*\{[^}]*color:\s*var\(--on-accent\)/);
    expect(css).toMatch(/\.btn-complete\.done\s*\{[^}]*color:\s*var\(--on-success\)/);
  });
});
