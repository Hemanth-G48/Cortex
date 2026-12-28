import { describe, expect, it } from 'vitest';
// @ts-expect-error the app tsconfig has no Node types; this test only runs under Node.
import { readFileSync } from 'node:fs';

// Vitest turns CSS imports into empty strings, so read the stylesheet directly.
const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8');
const rpgCss = read('../themes/rpg-theme.css');

describe('rpg-theme.css (F-02, F-20)', () => {
  it('has no fixed .rpg-sidebar rule', () => {
    expect(rpgCss).not.toMatch(/\.rpg-sidebar\s*\{/);
  });
});

describe('qc-* tokens outside the quest-centre theme (F-05)', () => {
  // --qc-* are declared only under [data-theme='quest-centre'], so qc-btn fills vanished elsewhere.
  it('declares --qc-gold on :root as well', () => {
    expect(read('../styles/theme.css')).toMatch(/:root\s*\{[^}]*--qc-gold:\s*#fbbf24/);
  });
});

describe('Quest Centre colours come from the design tokens (F-03)', () => {
  // F-03 was "RPG buttons had no fill without .theme-rpg". The Rpg* skin is gone: every Quest Centre
  // surface uses design/ui + --ds-* tokens, so no theme class on the root is needed or allowed.
  it('uses no theme-rpg class, rpg-* skin class or hex colour in the Quest Centre sources', () => {
    const css = read('../components/questcentre/quest-centre.css');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/var\(--rpg-/);
    const page = read('../pages/QuestCentreDashboard.tsx');
    expect(page).not.toMatch(/theme-rpg|rpg-btn/);
    expect(page).not.toMatch(/<div id="quest-centre-root"/);
  });
});

describe('rpg layout stacks its header above the content (F-02)', () => {
  it('uses a column so RpgHeader cannot take a 376px row beside the page', () => {
    expect(rpgCss).toMatch(/\.rpg-layout\s*\{[^}]*flex-direction:\s*column/);
  });
});
