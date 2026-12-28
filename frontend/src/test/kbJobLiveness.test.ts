import { describe, expect, it } from 'vitest';
import { isLiveJob, STALE_ACTIVE_JOB_MS } from '../utils/kbJobs';

// A queued/running job that is too old to trust as live must not drive the UI's fast
// polling: the backend leaves a `running` row behind when its process dies
// (resume_interrupted_jobs only runs at startup when KB_STARTUP_BACKFILL is on).
describe('isLiveJob', () => {
  const now = Date.parse('2026-12-28T12:00:00Z');

  it('treats a fresh queued or running job as live', () => {
    expect(isLiveJob({ status: 'queued', created_at: '2026-12-28T11:59:30Z' }, now)).toBe(true);
    expect(isLiveJob({ status: 'running', created_at: '2026-12-28T11:00:01Z' }, now)).toBe(true);
  });

  it('treats a queued/running job older than the limit as stale', () => {
    const created = new Date(now - STALE_ACTIVE_JOB_MS - 1000).toISOString();
    expect(isLiveJob({ status: 'running', created_at: created }, now)).toBe(false);
    expect(isLiveJob({ status: 'queued', created_at: created }, now)).toBe(false);
    // The seeded orphaned reindex row (2026-12-27T10:26:01 UTC).
    expect(isLiveJob({ status: 'running', created_at: '2026-12-27T10:26:01' }, now)).toBe(false);
  });

  it('never treats finished states as live', () => {
    for (const status of ['done', 'failed', 'interrupted'] as const) {
      expect(isLiveJob({ status, created_at: '2026-12-28T11:59:00Z' }, now)).toBe(false);
    }
  });

  it('parses the backend naive UTC timestamps as UTC, not local time', () => {
    // 2026-12-28T11:59:00 (no zone) is one minute old; read as local (IST) it would be hours old.
    expect(isLiveJob({ status: 'running', created_at: '2026-12-28T11:59:00' }, now)).toBe(true);
    expect(isLiveJob({ status: 'running', created_at: '2026-12-28 11:59:00' }, now)).toBe(true);
  });

  it('keeps the old fast-poll behaviour when created_at is missing or unparseable', () => {
    expect(isLiveJob({ status: 'running', created_at: null }, now)).toBe(true);
    expect(isLiveJob({ status: 'running', created_at: 'not-a-date' }, now)).toBe(true);
  });
});
