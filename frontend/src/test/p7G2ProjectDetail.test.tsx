import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { ProjectDetail } from '../components/vault/ProjectDetail';
import { endpoints } from '../services/api';

vi.mock('../hooks/useToast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('../services/api', () => ({
  endpoints: { projects: { tasks: vi.fn().mockResolvedValue([]) } },
}));

// The vault page appends this panel after every section (F-14): it must be scrolled to on open.
describe('ProjectDetail opens in view (F-14)', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('loads its tasks and scrolls its panel into view when it mounts', async () => {
    render(<ProjectDetail projectId={1} onClose={() => {}} />);
    await waitFor(() => expect(endpoints.projects.tasks).toHaveBeenCalledWith(1));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
  });
});
