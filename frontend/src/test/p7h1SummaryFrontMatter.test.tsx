import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SummaryPanel } from '../components/kb/SummaryPanel';
import { endpoints } from '../services/api';

const summaryWith = (content: string) =>
  ({ summary: { content, key_points: [], definitions: [], open_questions: [] } }) as never;

describe('SummaryPanel front matter (P7 H1, F-22)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not show a front-matter-only note as its summary', async () => {
    vi.spyOn(endpoints.kb.summaries, 'get').mockResolvedValue(
      summaryWith('---\ntitle: Front matter only probe\ntags: [probe]\n---…'),
    );
    render(<SummaryPanel documentId={1} />);
    expect(await screen.findByText('No summary text for this note.')).toBeTruthy();
    expect(screen.queryByText(/title: Front matter only probe/)).toBeNull();
  });

  it('keeps the body when a note has front matter and text', async () => {
    vi.spyOn(endpoints.kb.summaries, 'get').mockResolvedValue(
      summaryWith('---\ntitle: Cells\n---\nCells are the unit of life.'),
    );
    render(<SummaryPanel documentId={2} />);
    expect(await screen.findByText('Cells are the unit of life.')).toBeTruthy();
    expect(screen.queryByText(/title: Cells/)).toBeNull();
  });
});
