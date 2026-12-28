import { useState } from 'react';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { ProfileProvider } from '../context/ProfileContext';
import { AppShell } from './AppShell';

const Root = () => (
  <ProfileProvider>
    <AppShell />
  </ProfileProvider>
);

// A data router (one splat route; `AppRoutes` keeps routing inside it) so pages can block navigation with
// `LeaveGuard`. Created per mount, not at module level: tests render App at different URLs.
function App() {
  const [router] = useState(() => createBrowserRouter([{ path: '*', element: <Root /> }]));
  return <RouterProvider router={router} />;
}

export default App;
