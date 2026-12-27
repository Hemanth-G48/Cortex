import { describe, expect, it } from 'vitest';
// Vitest turns every CSS import into an empty string, so read the files directly (same as p7DesignTokens).
// @ts-expect-error the app tsconfig has no Node types; this test only runs under Node.
import { readFileSync } from 'node:fs';
import { JOB_TONE, STATUS_TONE } from '../components/kb/library/format';
import { contrast, designTokens, legacyTokens, readCss } from './cssTokens';

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8');
// Module-island blocks live in theme.css; the global tokens are light/dark through design/compat.css (Stage B).
const themeCss = ['../styles/theme.css', '../themes/rpg-theme.css']
  .map((f) => read(f))
  .join('\n')
  .replace(/\/\*[\s\S]*?\*\//g, '');

type Tokens = Record<string, string>;
const tokenBlocks = [...themeCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
  ([, sel, body]): [string, Tokens] => [
    sel.split(';').pop()!.trim(),
    Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()])),
  ],
);
const root = legacyTokens('dark');
// Every theme: light, dark, and each dark module island over the dark root.
const themes: [string, Tokens][] = [
  ['light', legacyTokens('light')],
  ['dark', root],
  ...tokenBlocks
    .filter(([sel, t]) => /^\[data-theme='[\w-]+'\]$/.test(sel) && t['--text-primary'])
    .map(([sel, t]): [string, Tokens] => [sel, { ...root, ...t }]),
];

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = (rgb: number[]) => {
  const [r, g, b] = rgb.map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: number[], b: number[]) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/**
 * Contrast of a text colour (hex or var(--token)) drawn on a surface (hex or var(--token)),
 * with an optional #RRGGBBaa tint painted behind the text, as the components do.
 */
const resolveColor = (t: Tokens, v: string) => (v.startsWith('var(') ? t[v.slice(4, -1)] : v);
const chipRatio = (t: Tokens, text: string, surface: string, tint?: string) => {
  const resolve = (v: string) => (v.startsWith('var(') ? t[v.slice(4, -1)] : v);
  const base = hex(resolve(surface));
  let bg = base;
  if (tint) {
    const a = parseInt(tint.slice(7, 9), 16) / 255;
    bg = hex(tint.slice(0, 7)).map((c, i) => Math.round(c * a + base[i] * (1 - a)));
  }
  return ratio(hex(resolve(text)), bg);
};

const SURFACES = ['var(--bg-primary)', 'var(--bg-card)', 'var(--bg-hover)'];
const src = (rel: string) => read(rel);

describe('p7_h2 chip text on tinted fills (WCAG AA 4.5:1 in every theme)', () => {
  it('finds every theme token set', () => {
    expect(themes.length).toBeGreaterThanOrEqual(6);
  });

  // N-06: pending tag chips (DocumentTagsEditor) and the tag warnings (LibraryModals) used #b45309 (2.75:1).
  it('N-06: pending tag chip and modal warnings use a token that reaches 4.5:1', () => {
    expect(src('../components/kb/library/DocumentTagsEditor.tsx')).not.toContain('#b45309');
    expect(src('../components/kb/library/LibraryModals.tsx')).not.toContain('#b45309');
    for (const [name, t] of themes)
      for (const s of SURFACES)
        expect(chipRatio(t, 'var(--warning)', s, '#f59e0b22'), `${name} ${s}`).toBeGreaterThanOrEqual(4.5);
  });

  // N-01 residual: vault-search source chips (FTS, ...) used #047857 on the #10b98122 tint (2.59:1).
  it('N-01: vault-search source chips use a token that reaches 4.5:1', () => {
    expect(src('../components/kb/CitationResultCard.tsx')).not.toContain('#047857');
    for (const [name, t] of themes)
      for (const s of SURFACES)
        expect(chipRatio(t, 'var(--success)', s, '#10b98122'), `${name} ${s}`).toBeGreaterThanOrEqual(4.5);
  });

  // N-08: the "+ click to add" hint in empty week cells used #505050 on #1e1e1e (2.07:1).
  it('N-08: empty-cell "+ click to add" hint uses the muted-text token', () => {
    expect(src('../components/rpg/WeeklyCalendar.tsx')).not.toContain('#505050');
    for (const [name, t] of themes)
      for (const s of SURFACES)
        expect(chipRatio(t, 'var(--text-muted)', s), `${name} ${s}`).toBeGreaterThanOrEqual(4.5);
  });

  // N-07: job and document-status badges (Badge tone="subtle") are text over an opaque tint. Stage B made every tone a theme token,
  // so the contract is that each tone's text token reaches 4.5:1 on its own subtle fill in light and dark. (Ported from the JOB_COLORS chip.)
  it('N-07: every job and status badge tone reaches 4.5:1 on its tint', () => {
    const css = readCss('../design/tokens.css');
    const tones = new Set([...Object.values(JOB_TONE), ...Object.values(STATUS_TONE)]);
    for (const mode of ['light', 'dark'] as const) {
      const t = designTokens(css, mode);
      for (const tone of tones) {
        // The neutral badge is secondary text on the active surface (see .ds-badge-neutral.ds-badge-subtle).
        const [fg, bg] = tone === 'neutral' ? ['--ds-text-secondary', '--ds-surface-active'] : [`--ds-${tone}`, `--ds-${tone}-subtle`];
        expect(contrast(t[fg], t[bg]), `${tone} ${mode}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
