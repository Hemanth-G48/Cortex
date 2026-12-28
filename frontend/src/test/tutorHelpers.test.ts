import { describe, it, expect } from 'vitest';
import { ApiError } from '../data/errors';
import { errorSentence, humanize, isSessionGone, sessionChipLabel, turnsFromTranscript } from '../components/tutor/tutorHelpers';

describe('tutor helpers', () => {
  it('humanize turns backend codes into sentences', () => {
    expect(humanize('review_prerequisite')).toBe('Review prerequisite');
    expect(humanize('')).toBe('');
  });

  it('isSessionGone sees a typed 404, the legacy API 404 text and the raw stream body', () => {
    expect(isSessionGone(new ApiError({ kind: 'http', status: 404, message: 'API 404: x' }))).toBe(true);
    expect(isSessionGone(new Error('API 404: Tutor session not found'))).toBe(true);
    expect(isSessionGone(new Error('{"detail":"Tutor session not found"}'))).toBe(true);
    expect(isSessionGone(new Error('Tutor is offline'))).toBe(false);
  });

  it('errorSentence never shows raw JSON or the API <status> prefix', () => {
    expect(errorSentence(new Error('{"detail":"Document not found"}'))).toBe('Document not found');
    expect(errorSentence(new Error('API 500: boom'))).toBe('boom');
    expect(errorSentence(new Error('Tutor is offline'))).toBe('Tutor is offline');
    expect(errorSentence(new ApiError({ kind: 'network', message: 'x' }))).toMatch(/Can't reach the server/);
  });

  it('sessionChipLabel tells same-titled sessions apart by start time', () => {
    const a = sessionChipLabel({ id: 1, title: 'Study', created_at: '2026-12-24T09:05:00+05:30' });
    const b = sessionChipLabel({ id: 2, title: 'Study', created_at: '2026-12-25T00:30:00+05:30' });
    expect(a).not.toBe(b);
    expect(sessionChipLabel({ id: 3 })).toBe('Session 3');
  });

  it('turnsFromTranscript pairs user and assistant rows', () => {
    const turns = turnsFromTranscript(
      [
        { id: 1, role: 'user', content: 'Q', sources: [], mode: 'chat', steps: null, created_at: null },
        { id: 2, role: 'assistant', content: 'A', sources: [], mode: 'solve', steps: [], created_at: null },
      ] as never,
      9,
    );
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ kind: 'solve', message: 'Q', reopened: true });
  });
});
