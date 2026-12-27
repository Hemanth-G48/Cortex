import { createContext, useContext } from 'react';

export const TabsContext = createContext<{ base: string; value: string } | null>(null);

export const useTabs = () => {
  const ctx = useContext(TabsContext);
  if (!ctx) throw new Error('TabPanel must be rendered inside <Tabs>');
  return ctx;
};
