import { describe, expect, it } from 'vitest';
// @ts-expect-error the app tsconfig has no Node types; this test only runs under Node.
import { readFileSync } from 'node:fs';

// Vitest turns CSS imports into empty strings, so read the stylesheets directly.
const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8');

// Layout proof is on real pixels (VQA harness); these check that the grid tracks cannot grow to min-content.
describe('grid tracks may shrink below content (F-06, F-07, F-08)', () => {
  it('fitness-hub layout column uses minmax(0, 1fr) so the weekly strip scrolls inside its box (F-07)', () => {
    expect(read('../components/fitnesshub/fitnessHub.css')).toMatch(/\.fh-layout\s*\{[^}]*grid-template-columns:\s*300px\s+minmax\(0,\s*1fr\)/);
  });

  it('habit-tracker layout column uses minmax(0, 1fr) so the habit card row scrolls inside its box (F-08)', () => {
    expect(read('../components/habittracker/habitTracker.css')).toMatch(/\.ht-layout\s*\{[^}]*grid-template-columns:\s*300px\s+minmax\(0,\s*1fr\)/);
  });

  it('vault fixed grid uses minmax(0, 1fr) so habit cards cannot push the page wider (F-06)', () => {
    expect(read('../styles/theme.css')).toMatch(/\.vault-grid\.vault-grid-fixed\s*\{[^}]*repeat\(var\(--vault-cols,\s*3\),\s*minmax\(0,\s*1fr\)\)/);
  });

  it('lays the vault week grid out as a 4-week x 7-day matrix that fits its card (I2-07)', () => {
    expect(read('../components/vault/habit-cards.css')).toMatch(/\.weekgrid\s*\{[^}]*grid-template-columns:\s*repeat\(7,\s*var\(--ds-space-4\)\)[^}]*grid-auto-flow:\s*row/);
    expect(read('../styles/theme.css')).toMatch(/\.weekgrid\s*\{[^}]*max-width:\s*100%/);
    expect(read('../styles/theme.css')).not.toMatch(/\.weekgrid\s*\{[^}]*overflow-x:\s*auto/);
  });

  it('fitness-hub expense row uses minmax(0, 1fr) beside its 260px donut card (F-07)', () => {
    expect(read('../components/fitnesshub/fitnessHub.css')).toMatch(/\.fh-expense-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*260px/);
  });

  it('fitness-hub muscle grid uses six minmax(0, 1fr) tracks (F-07)', () => {
    expect(read('../components/fitnesshub/fitnessHub.css')).toMatch(/\.fh-muscle-grid\s*\{[^}]*repeat\(6,\s*minmax\(0,\s*1fr\)\)/);
  });

  it('fitness-hub expense cards use minmax(0, 1fr) so the fourth card is not hidden under the donut (F-07)', () => {
    expect(read('../components/fitnesshub/fitnessHub.css')).toMatch(/\.fh-expense-row\s*\{[^}]*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
  });
});
