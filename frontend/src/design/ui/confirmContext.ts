import { createContext, useContext } from 'react';

export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** 'danger' = destructive: the confirm button is red and Cancel takes the initial focus. */
  tone?: 'default' | 'danger';
}

export type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

export const ConfirmContext = createContext<ConfirmFn | null>(null);

/**
 * `const confirm = useConfirm(); if (!(await confirm({ title: 'Delete task?', tone: 'danger' }))) return;`
 * Replaces window.confirm / confirmDelete. Resolves true on confirm, false on cancel/Escape/backdrop.
 * Requires <ConfirmProvider> (mounted in main.tsx). Without a provider it resolves false: never silently confirms.
 */
export const useConfirm = (): ConfirmFn => useContext(ConfirmContext) ?? (() => Promise.resolve(false));
