import type { ReactNode } from 'react';
import { RpgHeader } from './RpgHeader';

interface RpgLayoutProps {
  children: ReactNode;
}

export const RpgLayout = ({ children }: RpgLayoutProps) => {
  return (
    <div className="theme-rpg rpg-layout">
      <RpgHeader />
      <div style={{ display: 'flex', flex: 1, marginTop: '73px' }}>
        <main className="rpg-main">
          {children}
        </main>
      </div>
    </div>
  );
};
