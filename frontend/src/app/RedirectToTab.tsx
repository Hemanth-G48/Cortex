import { Navigate, useLocation } from 'react-router-dom';
import { mergeTarget } from './redirects';

/** Legacy URL -> hub tab, `replace` navigation; params merge rules are in `mergeTarget`. */
export function RedirectToTab({ to }: { to: string }) {
  const { search, hash } = useLocation();
  return <Navigate to={mergeTarget(to, search, hash)} replace />;
}
