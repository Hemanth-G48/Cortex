import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { ProjectDetail } from '../components/vault/ProjectDetail';
import { endpoints } from '../services/api';

vi.mock('../hooks/useToast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('../services/api', () => ({
  endpoints: { projects: { tasks: vi.fn().mockResolvedValue([]) } },
}));

// The vault page appends this panel after every section (F-14): it must be scrolled to on open.
// It must not use scrollIntoView: Chromium moves the keyboard Tab start point to the element it
// scrolls to, so the first Tab after load would land in the panel instead of the skip link (F-10).
describe('ProjectDetail opens in view (F-14, F-10)', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
    Element.prototype.getBoundingClientRect = vi.fn(() => ({ top: 500 }) as DOMRect);
  });

  it('loads its tasks and scrolls the window so the panel top is at the viewport top', async () => {
    render(<ProjectDetail projectId={1} onClose={() => {}} />);
    await waitFor(() => expect(endpoints.projects.tasks).toHaveBeenCalledWith(1));
    expect(window.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 500 }));
  });

  it('does not call scrollIntoView, which moves the keyboard focus start point', async () => {
    render(<ProjectDetail projectId={1} onClose={() => {}} />);
    await waitFor(() => expect(endpoints.projects.tasks).toHaveBeenCalledWith(1));
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });
});
