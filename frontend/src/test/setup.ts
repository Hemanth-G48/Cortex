import '@testing-library/jest-dom/vitest';
import { beforeEach } from 'vitest';
import { resetRequestCache } from '../data/testing';
import { resetPracticeSessions } from '../components/shared/practice/sessionStore';

// The request cache is module-level: without this a value cached by one test leaks into the next.
beforeEach(() => {
  resetRequestCache();
  resetPracticeSessions(); // CR-G2-3: a running Practice session lives in a module store
});

// sigma's bundle reads WebGL enum constants off these globals at module scope;
// jsdom does not define them, so provide stubs carrying the values sigma uses.
globalThis.WebGLRenderingContext = class {
  static TRIANGLES = 0x0004;
} as unknown as typeof WebGLRenderingContext;
globalThis.WebGL2RenderingContext = class {
  static BOOL = 0x8b56;
  static BYTE = 0x1400;
  static UNSIGNED_BYTE = 0x1401;
  static SHORT = 0x1402;
  static UNSIGNED_SHORT = 0x1403;
  static INT = 0x1404;
  static UNSIGNED_INT = 0x1405;
  static FLOAT = 0x1406;
} as unknown as typeof WebGL2RenderingContext;

// jsdom logs "not implemented" for scrollTo; route-change code calls it.
if (typeof window !== 'undefined') window.scrollTo = (() => {}) as typeof window.scrollTo; // some files run in the node environment
