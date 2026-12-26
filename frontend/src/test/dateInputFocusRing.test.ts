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

  // F-17 residual: the last stop of a native date input (its picker button) leaves the host without
  // :focus-visible, so the ring must also apply while focus is anywhere inside the input.
  it('theme.css draws the ring while focus is inside a date input (focus-within)', () => {
    // A variable path keeps Vite from rewriting the URL (see the test above).
    const rel = '../styles/theme.css';
    const css = readFileSync(new URL(rel, import.meta.url), 'utf8') as string;
    expect(css).toMatch(/input\[type="date"\]:focus-within\s*\{[^}]*outline:\s*2px solid/);
  });
});
