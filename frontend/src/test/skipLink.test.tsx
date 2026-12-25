import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import App from '../App';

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
    const css = readFileSync(resolve(__dirname, '../styles/theme.css'), 'utf8');
    expect(css).toMatch(/\.skip-link:focus(-visible)?\s*\{[^}]*top:\s*/);
  });
});
