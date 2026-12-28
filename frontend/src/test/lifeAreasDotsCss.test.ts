import { describe, expect, it } from 'vitest';
// @ts-expect-error the app tsconfig has no Node types; this test only runs under Node.
import { readFileSync } from 'node:fs';

// Vitest turns CSS imports into empty strings, so read the stylesheet directly.
// A variable path keeps Vite from rewriting `new URL('literal', import.meta.url)` into an asset URL.
const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8');
const rule = (selector: string) => read('../components/lifeplanner/life.css').match(new RegExp(`${selector.replace(/\./g, '\\.')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';

// Ported from lifeAreasDots.test.tsx: the unfilled dot is text-muted (contrast passes on every theme), never the border token.
describe('/life-areas satisfaction dot colours', () => {
  it('draws unfilled dots in the text-muted token and filled dots in the primary token', () => {
    expect(rule('.lf-dot')).toContain('color: var(--ds-text-muted)');
    expect(rule('.lf-dot')).not.toContain('--ds-border');
    expect(rule('.lf-dot.is-on')).toContain('color: var(--ds-primary)');
  });
});
