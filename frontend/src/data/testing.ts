import { clearCache } from './cache';

/** Forget every cached request. `src/test/setup.ts` calls this before each test so values never leak between tests. */
export const resetRequestCache = (): void => clearCache();
