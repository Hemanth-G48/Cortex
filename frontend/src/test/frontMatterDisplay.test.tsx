import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CitationResultCard } from '../components/kb/CitationResultCard';
import { ChunksList } from '../components/kb/library/DocumentDrawer';
import type { KbChunk, KbSearchItem } from '../services/api';

const FRONT = '---\ntitle: Gradient descent\ntags: [ml, optimisation]\n---\n';

const searchItem = (snippet: string) =>
  ({
    chunk_id: 1,
    document_id: 2,
    seq: 0,
    title: 'gradient-descent-archived-copy',
    snippet,
    score: 0.5,
    mode: 'hybrid',
    source_path: 'gradient-descent-archived-copy.md',
    heading_path: null,
    doc_type: 'md',
    doc_date: null,
    char_start: 0,
    char_end: 40,
    sources: null,
  }) as unknown as KbSearchItem;

const chunk = (id: number, seq: number, content: string): KbChunk => ({
  id,
  document_id: 2,
  seq,
  content,
  char_start: 0,
  char_end: content.length,
  heading_path: null,
  token_estimate: 10,
});

describe('front matter is not shown as note text (F-04, F-22)', () => {
  it('a result whose snippet is only front matter shows no dash and no YAML', () => {
    render(<CitationResultCard item={searchItem(FRONT)} query="gradient" />);
    expect(screen.queryByText('—')).toBeNull();
    expect(screen.queryByText(/title:/)).toBeNull();
  });

  it('keeps the body of a snippet that has front matter in front of it', () => {
    render(<CitationResultCard item={searchItem(`${FRONT}<mark>Gradient</mark> descent is an optimiser.`)} query="gradient" />);
    expect(screen.getByText('Gradient', { selector: 'mark' })).toBeTruthy();
    expect(screen.queryByText(/title:/)).toBeNull();
  });

  it('the drawer chunk list hides a front-matter-only chunk and counts only visible chunks', () => {
    render(<ChunksList chunks={[chunk(1, 0, FRONT), chunk(2, 1, 'Gradient descent minimizes the loss.')]} />);
    expect(screen.getByText('🧩 Chunks (1)')).toBeTruthy();
    expect(screen.queryByText(/title: Gradient descent/)).toBeNull();
    expect(screen.getByText('Gradient descent minimizes the loss.')).toBeTruthy();
  });
});
