import { describe, it, expect, afterEach } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import App from '../App';

// Legacy paths keep working after the nav regroup (INFORMATION_ARCHITECTURE.md §5, R3 and R4).
// Default applied by the orchestrator, owner not yet decided (IA-D4).
describe('legacy route redirects', () => {
  afterEach(() => {
    window.history.replaceState({}, '', '/');
  });

  it('p7_legacy_paths_redirect: /kb resolves to /knowledge-base', async () => {
    window.history.replaceState({}, '', '/kb');
    render(<App />);
    await waitFor(() => expect(window.location.pathname).toBe('/knowledge-base'));
  });

  it('p7_legacy_paths_redirect: /habits/archive resolves to /archive-habits', async () => {
    window.history.replaceState({}, '', '/habits/archive');
    render(<App />);
    await waitFor(() => expect(window.location.pathname).toBe('/archive-habits'));
  });
});
