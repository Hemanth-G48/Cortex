import type { AppRoute } from './types';

/**
 * Routes owned by package E1. Empty on purpose (C1): the hub roots, detail routes and
 * redirects live in core.routes.tsx. A package adds or overrides a route here, as lazy
 * elements only, so no two packages ever edit the same line of the app frame.
 */
export const routes: AppRoute[] = [];
