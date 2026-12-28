import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CitationResultCard } from '../components/kb/CitationResultCard';
import type { KbSearchItem } from '../services/api';
import { designTokens, readCss } from './cssTokens';

const item: KbSearchItem = {
  chunk_id: 1,
  document_id: 1,
  seq: 0,
  title: 'Gradient descent',
  snippet: 'Steps follow the <mark>negative</mark> gradient.',
  score: 0.5,
  mode: 'hybrid',
  source_path: 'ml/gradient-descent.md',
  heading_path: null,
  doc_type: 'note',
  doc_date: null,
  char_start: 0,
  char_end: 10,
  sources: null,
};

const css = readCss('../components/kb/secondBrain.css');
const rule = (selector: string): string => {
  const m = new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css);
  return m ? m[1] : '';
};

// The invariants of the old inline-style checks, now read from the stylesheet the component uses.
describe('DS-4 layout defects', () => {
  it('p7_snippet_text_uses_defined_token: snippet colour is a token the themes define', () => {
    render(<CitationResultCard item={item} query="gradient" />);
    const snippet = screen.getByText(/Steps follow the/).closest('p')!;
    expect(snippet).toHaveClass('sb-snippet');
    // A result snippet is body text: --ds-text, defined in both themes (the old bug used a token defined nowhere).
    const colour = /color:\s*var\((--[\w-]+)\)/.exec(rule('.sb-result .sb-snippet'))?.[1];
    expect(colour).toBe('--ds-text');
    for (const mode of ['light', 'dark'] as const) expect(designTokens(readCss('../design/tokens.css'), mode)[colour!]).toBeTruthy();
  });

  it('p7_result_title_has_no_outlined_bar: the title link carries no border', () => {
    render(<CitationResultCard item={item} query="gradient" />);
    const title = screen.getByRole('button', { name: 'Gradient descent' });
    expect(title.className).not.toContain('btn-ghost');
    expect(title).toHaveClass('sb-item-title');
    expect(rule('.sb-item-title')).toMatch(/border:\s*0/);
  });
});
