import { describe, expect, it } from 'vitest';
import { ACCENT_IDS, contrast, designTokens, readCss, stripComments, type Mode, type Tokens } from './cssTokens';

const css = readCss('../design/tokens.css');
const MODES: Mode[] = ['light', 'dark'];

type Pair = { fg: string; bg: string; min: number; kind: 'text' | 'ui' };

const SURFACES = ['--ds-bg', '--ds-surface', '--ds-surface-raised', '--ds-surface-sunken', '--ds-surface-hover'];
const ALL_SURFACES = [...SURFACES, '--ds-surface-active'];
const SEMANTIC = ['success', 'warning', 'danger', 'info'];

/** Every text/background (4.5:1) and UI-component (3:1) pair the design layer promises. */
export const pairs = (): Pair[] => {
  const p: Pair[] = [];
  const text = (fg: string, bgs: string[]) => bgs.forEach((bg) => p.push({ fg, bg, min: 4.5, kind: 'text' }));
  const ui = (fg: string, bgs: string[]) => bgs.forEach((bg) => p.push({ fg, bg, min: 3, kind: 'ui' }));
  ['--ds-text', '--ds-text-secondary', '--ds-text-muted'].forEach((t) => text(t, ALL_SURFACES));
  text('--ds-primary', [...SURFACES, '--ds-primary-subtle']);
  text('--ds-on-primary', ['--ds-primary', '--ds-primary-hover', '--ds-primary-active']);
  text('--ds-secondary', ['--ds-surface', '--ds-bg', '--ds-secondary-subtle']);
  for (const s of SEMANTIC) {
    text(`--ds-${s}`, [...SURFACES, `--ds-${s}-subtle`]);
    text(`--ds-on-${s}`, [`--ds-${s}`]);
  }
  ui('--ds-border-strong', ['--ds-bg', '--ds-surface', '--ds-surface-raised']);
  ui('--ds-focus-ring', SURFACES);
  ui('--ds-primary', ['--ds-bg', '--ds-surface']);
  for (let i = 1; i <= 6; i++) ui(`--ds-chart-${i}`, ['--ds-surface', '--ds-bg']);
  return p;
};

const states: [string, Tokens][] = MODES.flatMap((m) => ACCENT_IDS.map((a): [string, Tokens] => [`${m}/${a}`, designTokens(css, m, a)]));

describe('design tokens: contrast (WCAG AA)', () => {
  it('declares every token the pair list needs, in both modes', () => {
    for (const [name, t] of states) for (const { fg, bg } of pairs()) {
      expect(t[fg], `${name} ${fg}`).toMatch(/^#[0-9a-f]{6}$/i);
      expect(t[bg], `${name} ${bg}`).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it.each(states)('%s: text pairs >= 4.5:1 and UI pairs >= 3:1', (_name, t) => {
    const failures = pairs()
      .map((x) => ({ ...x, r: contrast(t[x.fg], t[x.bg]) }))
      .filter((x) => x.r < x.min)
      .map((x) => `${x.fg} ${t[x.fg]} on ${x.bg} ${t[x.bg]} = ${x.r.toFixed(2)}:1 (need ${x.min})`);
    expect(failures).toEqual([]);
  });

  it('dark is a designed ladder: surfaces rise bg < surface < raised and are not an inversion of light', () => {
    const l = designTokens(css, 'light');
    const d = designTokens(css, 'dark');
    const lum = (hex: string) => contrast(hex, '#000000');
    expect(lum(d['--ds-bg'])).toBeLessThan(lum(d['--ds-surface']));
    expect(lum(d['--ds-surface'])).toBeLessThan(lum(d['--ds-surface-raised']));
    expect(l['--ds-text']).not.toBe(d['--ds-text']);
    // reduced saturation in dark: pure white/black are not used for text or the page
    expect(d['--ds-text'].toLowerCase()).not.toBe('#ffffff');
    expect(d['--ds-bg'].toLowerCase()).not.toBe('#000000');
  });
});

describe('design tokens: no scattered values', () => {
  it('the new layer (everything but tokens.css and compat.css) contains no hex colours', () => {
    const files = ['../design/base.css', '../design/ui/ui.css'];
    for (const f of files) expect(stripComments(readCss(f)), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('type scale never goes below 11px and spacing follows the 4px base', () => {
    const l = designTokens(css, 'light');
    const rootBlock = Object.fromEntries([...stripComments(css).matchAll(/(--ds-(?:text|space)-[\w-]+)\s*:\s*([\d.]+)rem/g)].map((m) => [m[1], parseFloat(m[2]) * 16]));
    expect(l).toBeDefined();
    for (const [k, px] of Object.entries(rootBlock)) {
      if (k.startsWith('--ds-text-')) expect(px, k).toBeGreaterThanOrEqual(11);
      else expect(px % 4, k).toBe(0);
    }
  });

  it('collapses motion under prefers-reduced-motion in the token layer and in base.css', () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce[\s\S]*--ds-duration-base:\s*0\.01ms/);
    expect(readCss('../design/base.css')).toMatch(/prefers-reduced-motion: reduce[\s\S]*animation-duration:\s*0\.01ms/);
  });

  it('uses a system font stack: no network font anywhere in the stylesheets', () => {
    expect(css).not.toMatch(/googleapis|gstatic|@font-face|url\(/);
    for (const f of ['../styles/theme.css', '../themes/rpg-theme.css', '../index.css']) expect(readCss(f), f).not.toMatch(/fonts\.googleapis|fonts\.gstatic/);
  });
});
