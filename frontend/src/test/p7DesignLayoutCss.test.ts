import { describe, expect, it } from 'vitest';
// Vitest turns CSS imports into empty strings, so read the stylesheet directly.
// @ts-expect-error the app tsconfig has no Node types; this test only runs under Node.
import { readFileSync } from 'node:fs';

// A variable path keeps Vite from rewriting `new URL('literal', import.meta.url)` into an asset URL.
const rel = '../styles/theme.css';
const css = readFileSync(new URL(rel, import.meta.url), 'utf8') as string;
const rule = (selector: string) => {
  const m = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]]/g, '\\$&')}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : '';
};

describe('DS-4 layout defects (stylesheet)', () => {
  it('p7_theme_switcher_wraps_instead_of_clipping: nine buttons wrap inside the 200px sidebar', () => {
    expect(rule('.theme-switcher')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('.theme-switcher-btn')).toMatch(/min-width:\s*0|flex:\s*1\s+0\s+\d/);
  });

  it('p7_main_content_clears_floating_buttons: page bottom padding leaves room for the FABs', () => {
    // FABs sit at bottom 1.5rem and are 52-56px high, so the content needs >= 5.5rem below it.
    expect(rule('.main-content')).toMatch(/padding-bottom:\s*(6|7)rem/);
  });
});
