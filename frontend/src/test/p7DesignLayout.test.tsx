import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CitationResultCard } from '../components/kb/CitationResultCard';
import type { KbSearchItem } from '../services/api';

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

describe('DS-4 layout defects', () => {
  it('p7_snippet_text_uses_defined_token: snippet colour is a token the themes define', () => {
    render(<CitationResultCard item={item} query="gradient" />);
    const snippet = screen.getByText(/Steps follow the/).closest('p')!;
    // --text is defined nowhere, so the old fallback (#111) won on dark themes: 1.08:1.
    expect(snippet.style.color).toBe('var(--text-primary)');
  });

  it('p7_result_title_has_no_outlined_bar: the title link carries no border', () => {
    render(<CitationResultCard item={item} query="gradient" />);
    const title = screen.getByRole('button', { name: 'Gradient descent' });
    expect(title.className).not.toContain('btn-ghost');
    expect(title.style.borderStyle).toBe('none');
  });
});
