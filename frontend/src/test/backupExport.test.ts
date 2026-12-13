import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { endpoints } from '../services/api/endpoints';

// Bug 2: the server route is POST-only (kb_backup.py export_backup), but
// backup.export went through downloadAsFile, which sends a GET.
describe('backup export sends POST', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let createObjectURL: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      blob: async () => new Blob(['zip']),
    }));
    vi.stubGlobal('fetch', fetchMock);
    createObjectURL = vi.fn(() => 'blob:fake');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    // jsdom anchor click is a no-op anchor navigation; keep it quiet.
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('endpoints.kb.backup.export fetches the export URL with POST', async () => {
    await endpoints.kb.backup.export();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit | undefined];
    expect(url).toBe('/api/kb/backup/export');
    expect(init?.method).toBe('POST');
  });
});
