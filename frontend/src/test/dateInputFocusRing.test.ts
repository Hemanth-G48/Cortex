import { describe, it, expect } from 'vitest';
// @ts-expect-error the app tsconfig has no Node types; this test only runs under Node.
import { readFileSync } from 'node:fs';

// F-17: native date inputs (study-plans exam date) need a focus-visible outline in theme.css.
// The rule's presence is checked here; that the ring is visible on pixels is proven only by the QA harness.
describe('date input focus ring (F-17)', () => {
  it('theme.css has a focus-visible outline rule for input[type="date"]', () => {
    // A variable path keeps Vite from rewriting the URL into an asset.
    const rel = '../styles/theme.css';
    const css = readFileSync(new URL(rel, import.meta.url), 'utf8') as string;
    expect(css).toMatch(/input\[type="date"\]:focus-visible\s*\{[^}]*outline:\s*2px solid/);
  });
});
