import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// F-17: native date inputs (study-plans exam date) need a focus-visible outline in theme.css.
// The rule's presence is checked here; that the ring is visible on pixels is proven only by the QA harness.
describe('date input focus ring (F-17)', () => {
  it('theme.css has a focus-visible outline rule for input[type="date"]', () => {
    const css = readFileSync(resolve(__dirname, '../styles/theme.css'), 'utf8');
    expect(css).toMatch(/input\[type="date"\]:focus-visible\s*\{[^}]*outline:\s*2px solid/);
  });
});
