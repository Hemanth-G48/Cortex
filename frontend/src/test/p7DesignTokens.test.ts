import { describe, expect, it } from 'vitest';
import { legacyTokens } from './cssTokens';
// Vitest turns every CSS import (even ?raw) into an empty string, so read the files directly.
// @ts-expect-error the app tsconfig has no Node types; this test only runs under Node.
import { readFileSync } from 'node:fs';

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8');
const themeCss = read('../styles/theme.css');
const rpgCss = read('../themes/rpg-theme.css');

type Tokens = Record<string, string>;

/** Top-level `selector { --token: value; }` blocks (token blocks never nest). */
const blocks = (css: string): [string, Tokens][] =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => [
    sel.split(';').pop()!.trim(), // drops a leading @import
    Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()])),
  ]);

const lum = (hex: string) => {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4]
    .map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// Stage B: the legacy :root block moved to design/compat.css (aliases onto design/tokens.css). The two real
// global themes are light and dark (legacy names resolved through the aliases); the dark module islands that
// pages still scope with data-theme on a wrapper are kept and checked on top of the dark base.
const all = [themeCss, rpgCss].flatMap(blocks);
const root = legacyTokens('dark');
const themes: [string, Tokens][] = [
  ['light (legacy aliases)', legacyTokens('light')],
  ['dark (legacy aliases)', root],
  ...all
    .filter(([sel, t]) => /^\[data-theme='[\w-]+'\]$/.test(sel) && t['--text-primary'])
    .map(([sel, t]): [string, Tokens] => [sel, { ...root, ...t }]),
];

// [text tokens, surface tokens they are drawn on]. Body text needs 4.5:1 (WCAG AA).
const families: [string[], string[]][] = [
  [['--text-primary', '--text-secondary', '--text-muted'], ['--bg-primary', '--bg-card', '--bg-hover', '--bg-sidebar']],
  [['--vault-text-primary', '--vault-text-muted'], ['--vault-bg-main', '--vault-bg-card']],
];
const rpgFamily: [string[], string[]] = [
  ['--rpg-text-primary', '--rpg-text-secondary', '--rpg-text-muted'],
  ['--rpg-bg-main', '--rpg-bg-card', '--rpg-bg-hover', '--rpg-bg-sidebar'],
];

const failures = (t: Tokens, fams: [string[], string[]][]) =>
  fams.flatMap(([texts, surfaces]) =>
    texts.flatMap((tx) =>
      surfaces
        .map((sf) => ({ tx, sf, r: ratio(t[tx], t[sf]) }))
        .filter(({ r }) => r < 4.5)
        .map(({ tx, sf, r }) => `${tx} ${t[tx]} on ${sf} ${t[sf]} = ${r.toFixed(2)}:1`),
    ),
  );

describe('p7_design_tokens_text_on_surface_aa', () => {
  it('finds the theme token sets it checks', () => {
    // light + dark + the 4 module islands (life-planner, quest-centre, habit-tracker, fitness-hub)
    expect(themes.length).toBeGreaterThanOrEqual(6);
  });

  it.each(themes)('%s: text tokens reach 4.5:1 on every surface token', (_name, t) => {
    expect(failures(t, families)).toEqual([]);
  });

  it('rpg palette text reaches 4.5:1 on its surfaces', () => {
    expect(failures(all.find(([sel]) => sel === '.theme-rpg')![1], [rpgFamily])).toEqual([]);
  });
});
