import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SummaryPanel } from '../components/kb/SummaryPanel';
import { endpoints } from '../services/api';

describe('SummaryPanel key points (P7 W6)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('p7_note_summary_keypoints_unique', async () => {
    vi.spyOn(endpoints.kb.summaries, 'get').mockResolvedValue({
      summary: {
        content: 'Cells are the unit of life.',
        key_points: ['Cells have membranes', 'cells have membranes ', 'Mitosis divides cells'],
        definitions: [],
        open_questions: [],
      },
    } as never);
    render(<SummaryPanel documentId={1} />);
    const items = await screen.findAllByRole('listitem');
    expect(items.map((li) => li.textContent)).toEqual(['Cells have membranes', 'Mitosis divides cells']);
  });
});
