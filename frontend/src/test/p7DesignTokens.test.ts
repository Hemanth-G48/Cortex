import { describe, expect, it } from 'vitest';
import { resolvedTokens } from './cssTokens';

type Tokens = Record<string, string>;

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

// Stage I: light and dark over the --ds-* tokens (design/tokens.css). The module islands, the legacy aliases and the
// retired RPG theme are gone, so the invariant "body text reaches AA on every surface" is checked on the two real themes.
const themes: [string, Tokens][] = [
  ['light', resolvedTokens('light')],
  ['dark', resolvedTokens('dark')],
];

// [text tokens, surface tokens they are drawn on]. Body text needs 4.5:1 (WCAG AA).
const families: [string[], string[]][] = [
  [['--ds-text', '--ds-text-secondary', '--ds-text-muted'], ['--ds-bg', '--ds-surface', '--ds-surface-hover', '--ds-surface-sunken']],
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
  it('finds the two theme token sets it checks', () => {
    expect(themes.length).toBe(2);
  });

  it.each(themes)('%s: text tokens reach 4.5:1 on every surface token', (_name, t) => {
    expect(failures(t, families)).toEqual([]);
  });
});
