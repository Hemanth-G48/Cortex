import { describe, expect, it } from 'vitest';
// Vitest turns CSS imports into empty strings, so read the stylesheet directly.
// @ts-expect-error the app tsconfig has no Node types; this test only runs under Node.
import { readFileSync } from 'node:fs';

// A variable path keeps Vite from rewriting `new URL('literal', import.meta.url)` into an asset URL.
const rel = '../styles/theme.css';
const css = readFileSync(new URL(rel, import.meta.url), 'utf8') as string;
// Stage B: the theme switcher moved to the design layer (design/ui/ui.css).
const uiRel = '../design/ui/ui.css';
const uiCss = readFileSync(new URL(uiRel, import.meta.url), 'utf8') as string;
const shellRel = '../components/layout/shell.css';
const shellCss = readFileSync(new URL(shellRel, import.meta.url), 'utf8') as string;
const rule = (selector: string, source: string = css) => {
  const m = source.match(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]]/g, '\\$&')}\\s*\\{([^}]*)\\}`));
  return m ? m[1] : '';
};

describe('DS-4 layout defects (stylesheet)', () => {
  it('p7_theme_switcher_wraps_instead_of_clipping: mode and accent buttons wrap inside the sidebar', () => {
    expect(rule('.theme-switcher-modes', uiCss)).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('.theme-switcher-accents', uiCss)).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('.theme-switcher-btn', uiCss)).toMatch(/min-width:\s*0|flex:\s*1\s+0\s+\d/);
  });

  it('p7_main_content_clears_floating_buttons: page bottom padding leaves room for the FABs', () => {
    // FABs sit at bottom 1.5rem and are 52-56px high, so the content needs >= 5.5rem below it.
    expect(rule('.app-shell > .shell-col > .main-content', shellCss)).toMatch(/padding:[^;]*\s(6|7)rem\s*;|padding-bottom:\s*(6|7)rem/);
  });
});
