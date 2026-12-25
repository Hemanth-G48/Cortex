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
