import type { ReactNode } from 'react';

/** One route. Package route files export a list of these; C1 ships them empty. */
export interface AppRoute {
  path: string;
  element: ReactNode;
}
