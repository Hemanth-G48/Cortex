import { Route, Routes } from 'react-router-dom';
import { NotFound } from '../NotFound';
import { appRoutes } from './table';

export function AppRoutes() {
  return (
    <Routes>
      {appRoutes.map((r) => <Route key={r.path} path={r.path} element={r.element} />)}
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
