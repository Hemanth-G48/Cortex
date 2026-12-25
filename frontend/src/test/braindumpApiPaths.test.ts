import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { brainDumpApi } from '../services/api/endpoints/task';

// F-18: the backend route is APIRouter(prefix="/api/braindumps") with "/" handlers.
// Calling "/api/braindumps" (no slash) redirects; call the slash form directly.
describe('brainDumpApi urls (trailing slash, no redirect)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ content: null }),
    }));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const calledUrl = () => String(fetchMock.mock.calls[0][0]);

  it('get calls /api/braindumps/', async () => {
    await brainDumpApi.get();
    expect(calledUrl()).toBe('/api/braindumps/');
  });

  it('save calls /api/braindumps/', async () => {
    await brainDumpApi.save('hello');
    expect(calledUrl()).toBe('/api/braindumps/');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'PUT' });
  });
});
