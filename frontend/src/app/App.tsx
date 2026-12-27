import { BrowserRouter } from 'react-router-dom';
import { ProfileProvider } from '../context/ProfileContext';
import { AppShell } from './AppShell';

function App() {
  return (
    <BrowserRouter>
      <ProfileProvider>
        <AppShell />
      </ProfileProvider>
    </BrowserRouter>
  );
}

export default App;
