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

describe('Quest Centre RPG tokens (F-03)', () => {
  // The RPG palette lives only under .theme-rpg; the RPG buttons on this page had no fill without it.
  it('puts the theme-rpg class on the Quest Centre root', () => {
    const page = read('../pages/QuestCentreDashboard.tsx');
    expect(page).toMatch(/<div id="quest-centre-root" className="theme-rpg">/);
  });
});
