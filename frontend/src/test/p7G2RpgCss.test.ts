import { describe, expect, it } from 'vitest';
// @ts-expect-error the app tsconfig has no Node types; this test only runs under Node.
import { readFileSync } from 'node:fs';

// Vitest turns CSS imports into empty strings, so read the stylesheet directly.
const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8');

describe('the RPG theme is gone (F-02, F-05, F-20)', () => {
  // rpg-theme.css, pixel-art.css and the data-theme island with the --qc-* tokens were deleted with the Rpg* skin:
  // nothing may import them back, and no .rpg-sidebar / .rpg-layout rule may exist anywhere.
  it('has no rpg stylesheet import and no rpg layout rule', () => {
    const index = read('../index.css');
    expect(index).not.toMatch(/rpg-theme|pixel-art/);
    expect(read('../styles/theme.css')).not.toMatch(/\.rpg-sidebar|\.rpg-layout|--qc-gold/);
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
