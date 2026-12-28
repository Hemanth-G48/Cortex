import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
// @ts-expect-error the app tsconfig has no Node types; this test only runs under Node.
import { readFileSync } from 'node:fs';
import App from '../app/App';

// F-10: a "Skip to content" link must be the first focusable element and
// jump to the main landmark. Layout (visible on focus) is proven only by QA.
describe('skip to content link', () => {
  it('is the first focusable element and targets the main content', () => {
    const { container } = render(<App />);
    const skip = screen.getByRole('link', { name: 'Skip to content' });
    expect(skip).toHaveAttribute('href', '#main-content');

    const focusable = container.querySelector(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    expect(focusable).toBe(skip);

    const target = container.querySelector('main.main-content');
    expect(target).toHaveAttribute('id', 'main-content');
  });

  it('has a focus rule in theme.css that brings the link on screen', () => {
    // A variable path keeps Vite from rewriting the URL into an asset.
    const rel = '../styles/theme.css';
    const css = readFileSync(new URL(rel, import.meta.url), 'utf8') as string;
    expect(css).toMatch(/\.skip-link:focus(-visible)?\s*\{[^}]*top:\s*/);
  });
});
