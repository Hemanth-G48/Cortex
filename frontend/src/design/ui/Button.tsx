import type { ComponentProps, MouseEvent, ReactNode } from 'react';
import { LoaderCircle } from '../icons';
import { cx } from './cx';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends Omit<ComponentProps<'button'>, 'children'> {
  /** primary: one per view; secondary: default; ghost: low emphasis; danger: destructive confirm. */
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner, sets aria-busy and ignores clicks. Focus stays on the button (no `disabled`). */
  loading?: boolean;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
  fullWidth?: boolean;
  children?: ReactNode;
}

export const Button = ({
  variant = 'secondary',
  size = 'md',
  loading = false,
  leadingIcon,
  trailingIcon,
  fullWidth,
  className,
  children,
  type = 'button',
  disabled,
  onClick,
  ...rest
}: ButtonProps) => {
  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (loading) {
      e.preventDefault();
      return;
    }
    onClick?.(e);
  };
  return (
    <button
      {...rest}
      type={type}
      className={cx('ds-btn', `ds-btn-${variant}`, `ds-btn-${size}`, fullWidth && 'ds-btn-full', loading && 'is-loading', className)}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={handleClick}
    >
      {loading ? <LoaderCircle className="ds-spin" size={16} aria-hidden="true" /> : leadingIcon}
      {children !== undefined && <span className="ds-btn-label">{children}</span>}
      {!loading && trailingIcon}
    </button>
  );
};

export interface IconButtonProps extends Omit<ComponentProps<'button'>, 'children' | 'aria-label'> {
  /** Required accessible name: an icon alone is not a label. */
  'aria-label': string;
  variant?: Exclude<ButtonVariant, 'primary'> | 'primary';
  size?: ButtonSize;
  loading?: boolean;
  /** The icon element, e.g. <X size={16} />. */
  children: ReactNode;
}

export const IconButton = ({ variant = 'ghost', size = 'md', loading = false, className, children, type = 'button', onClick, ...rest }: IconButtonProps) => (
  <button
    {...rest}
    type={type}
    className={cx('ds-btn', 'ds-btn-icon', `ds-btn-${variant}`, `ds-btn-${size}`, loading && 'is-loading', className)}
    aria-busy={loading || undefined}
    aria-disabled={loading || undefined}
    onClick={(e) => (loading ? e.preventDefault() : onClick?.(e))}
  >
    {loading ? <LoaderCircle className="ds-spin" size={16} aria-hidden="true" /> : children}
  </button>
);
