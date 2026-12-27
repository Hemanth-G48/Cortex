import type { MouseEvent, ReactNode } from 'react';
import { Button } from '../../design/ui';

interface RpgButtonProps {
  children: ReactNode;
  variant?: 'orange' | 'green' | 'ghost';
  size?: 'sm' | 'md';
  disabled?: boolean;
  onClick?: (e: MouseEvent<HTMLButtonElement>) => void;
  className?: string;
  type?: 'button' | 'submit';
}

/** Thin shim over the design-system Button for the dead LifeAreaModal; new code uses `design/ui` directly. */
export const RpgButton = ({ variant = 'orange', size = 'md', children, ...rest }: RpgButtonProps) => (
  <Button variant={variant === 'ghost' ? 'ghost' : 'primary'} size={size} {...rest}>{children}</Button>
);
