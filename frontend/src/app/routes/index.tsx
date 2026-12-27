import { lazy } from 'react';
import { Route, Routes } from 'react-router-dom';
import { appRoutes } from './table';

// Lazy: the 404 pulls the design primitives, which the first screen does not need.
const NotFound = lazy(() => import('../NotFound').then((m) => ({ default: m.NotFound })));

export function AppRoutes() {
  return (
    <Routes>
      {appRoutes.map((r) => <Route key={r.path} path={r.path} element={r.element} />)}
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
