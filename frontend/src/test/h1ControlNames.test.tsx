import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { BrainDumpWidget } from '../components/BrainDumpWidget';

// F-11 residual: form controls the QA sweep found without an accessible name.
const h = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn() }));

vi.mock('../services/api', () => ({
  brainDumpApi: { get: h.get, save: h.save },
  endpoints: { kb: { sources: { list: vi.fn().mockResolvedValue({ items: [] }) } } },
}));

describe('F-11 unlabelled controls: brain dump', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.get.mockResolvedValue({ content: '', linked_document_id: null });
  });

  it('BrainDumpWidget textarea has an accessible name', async () => {
    render(<MemoryRouter><BrainDumpWidget /></MemoryRouter>);
    expect(await screen.findByRole('textbox', { name: 'Brain dump notes' })).toBeInTheDocument();
  });
});
