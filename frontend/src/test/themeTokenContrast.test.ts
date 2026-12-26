import { describe, it, expect } from 'vitest';
// @ts-expect-error the app tsconfig has no Node types; this test only runs under Node.
import { readFileSync } from 'node:fs';

// F-09: text on the accent and success fills must reach WCAG AA 4.5:1.
// Reads the default :root tokens from theme.css (the first :root block only).
// A variable path keeps Vite from rewriting the URL into an asset.
const rel = '../styles/theme.css';
const css = readFileSync(new URL(rel, import.meta.url), 'utf8') as string;
const rootBlock = css.slice(css.indexOf(':root'), css.indexOf('}', css.indexOf(':root')));

const token = (name: string): string => {
  const m = rootBlock.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
  if (!m) throw new Error(`token --${name} not found in :root`);
  return m[1];
};

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};

const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('theme token contrast (F-09)', () => {
  it('dark text on the accent fill reaches 4.5:1', () => {
    expect(contrast(token('on-accent'), token('accent'))).toBeGreaterThanOrEqual(4.5);
  });

  it('dark text on the success fill reaches 4.5:1', () => {
    expect(contrast(token('on-success'), token('success-teal'))).toBeGreaterThanOrEqual(4.5);
  });

  it('the empty-state link uses the text-safe accent on dark surfaces (4.45:1 with --accent)', () => {
    expect(css).toMatch(/\.empty-message a\s*\{[^}]*color:\s*var\(--accent-text\)/);
    expect(contrast(token('accent-text'), token('bg-hover'))).toBeGreaterThanOrEqual(4.5);
  });

  it('the primary button and completed button use the on-fill tokens', () => {
    expect(css).toMatch(/\.btn-primary\s*\{[^}]*color:\s*var\(--on-accent\)/);
    expect(css).toMatch(/\.btn-complete\.done\s*\{[^}]*color:\s*var\(--on-success\)/);
  });
});
