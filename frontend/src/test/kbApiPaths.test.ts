import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { kbCaptureXpApi, kbGraphApi, kbSearchApi } from '../services/api/endpoints/kb';

// Bug 1: kb.ts paths started with "/api/" but core.request prepends BASE
// ("/api"), producing "/api/api/..." requests that 404.
describe('kb endpoint urls (no /api/api/)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({}),
    }));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const calledUrl = () => String(fetchMock.mock.calls[0][0]);

  it('kbSearchApi.query posts to /api/kb/search', async () => {
    await kbSearchApi.query('firewall');
    expect(calledUrl()).toBe('/api/kb/search');
    expect(calledUrl()).not.toContain('/api/api/');
  });

  it('kbGraphApi.list gets /api/kb/graph', async () => {
    await kbGraphApi.list({ source: 'vault' });
    expect(calledUrl()).toContain('/api/kb/graph');
    expect(calledUrl()).not.toContain('/api/api/');
  });

  it('kbGraphApi.stats gets /api/kb/stats', async () => {
    await kbGraphApi.stats();
    expect(calledUrl()).toBe('/api/kb/stats');
  });

  it('kbCaptureXpApi.award posts to /api/kb/capture-xp', async () => {
    await kbCaptureXpApi.award(10);
    expect(calledUrl()).toBe('/api/kb/capture-xp');
    expect(calledUrl()).not.toContain('/api/api/');
  });
});
