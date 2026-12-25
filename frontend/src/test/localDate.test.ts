import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { localIso } from '../utils/localDate';

// Node reads TZ at runtime; stub it to IST for this file only.
beforeAll(() => {
  vi.stubEnv('TZ', 'Asia/Calcutta');
});
afterAll(() => {
  vi.unstubAllEnvs();
});

describe('localIso', () => {
  it('p7_local_date_helper_ist', () => {
    const istMidnight = new Date('2026-12-25T00:30:00+05:30');
    expect(localIso(istMidnight)).toBe('2026-12-25');
    // The UTC form rolls back a day in IST mornings; the helper must not.
    expect(istMidnight.toISOString().slice(0, 10)).toBe('2026-12-24');
  });
});
