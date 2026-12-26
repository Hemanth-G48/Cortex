import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { CitationResultCard } from '../components/kb/CitationResultCard';
import { stripHeadingMarker } from '../utils/frontMatter';
import type { KbSearchItem } from '../services/api';

const searchItem = (snippet: string) =>
  ({
    chunk_id: 1,
    document_id: 2,
    seq: 0,
    title: 'gradient-descent',
    snippet,
    score: 0.5,
    mode: 'hybrid',
    source_path: 'gradient-descent.md',
    heading_path: null,
    doc_type: 'md',
    doc_date: null,
    char_start: 0,
    char_end: 40,
    sources: null,
  }) as unknown as KbSearchItem;

describe('N-04 search snippets do not show a markdown heading marker', () => {
  it('strips a leading heading marker and keeps the highlighted text', () => {
    expect(stripHeadingMarker('# <mark>Gradient</mark> <mark>descent</mark> notes')).toBe(
      '<mark>Gradient</mark> <mark>descent</mark> notes',
    );
    expect(stripHeadingMarker('### Deeper heading')).toBe('Deeper heading');
  });

  it('leaves text that only starts with a hash alone', () => {
    expect(stripHeadingMarker('#hashtag at the start')).toBe('#hashtag at the start');
    expect(stripHeadingMarker('plain text with # inside')).toBe('plain text with # inside');
  });

  it('the result card shows the snippet without the marker', () => {
    const { container } = render(
      <CitationResultCard item={searchItem('# <mark>Gradient</mark> <mark>descent</mark> is an optimiser.')} query="gradient" />,
    );
    expect(container.textContent).toContain('Gradient descent is an optimiser.');
    expect(container.textContent).not.toMatch(/#\s*Gradient/);
  });
});
