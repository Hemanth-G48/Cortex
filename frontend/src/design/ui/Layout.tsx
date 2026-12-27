import type { ReactNode, Ref } from 'react';
import { ArrowDown, ArrowUp, Minus } from '../icons';
import { cx } from './cx';
import { Skeleton } from './Feedback';

export interface PageHeaderProps {
  /** The page's single h1. */
  title: string;
  description?: ReactNode;
  /** Breadcrumb or back link above the title. */
  breadcrumb?: ReactNode;
  /** Right-aligned actions: one primary Button, the rest secondary/ghost. */
  actions?: ReactNode;
  /** Below the title row: Tabs or FilterBar. */
  children?: ReactNode;
  /** Ref to the h1 (tabIndex -1): the shell moves focus here after a route change. */
  titleRef?: Ref<HTMLHeadingElement>;
  className?: string;
}

export const PageHeader = ({ title, description, breadcrumb, actions, children, titleRef, className }: PageHeaderProps) => (
  <header className={cx('ds-page-header', className)}>
    {breadcrumb && <div className="ds-page-header-crumb">{breadcrumb}</div>}
    <div className="ds-page-header-row">
      <div className="ds-page-header-text">
        <h1 ref={titleRef} tabIndex={-1} className="ds-title-page">{title}</h1>
        {description && <p className="ds-page-header-desc">{description}</p>}
      </div>
      {actions && <div className="ds-page-header-actions">{actions}</div>}
    </div>
    {children && <div className="ds-page-header-extra">{children}</div>}
  </header>
);

export interface SectionHeaderProps {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  /** Heading level (default 2). Keep the outline sequential: h1 page, h2 section, h3 card. */
  level?: 2 | 3 | 4;
  className?: string;
}

export const SectionHeader = ({ title, description, actions, level = 2, className }: SectionHeaderProps) => {
  const Heading = `h${level}` as 'h2' | 'h3' | 'h4';
  return (
    <div className={cx('ds-section-header', className)}>
      <div>
        <Heading className="ds-title-section">{title}</Heading>
        {description && <p className="ds-section-desc">{description}</p>}
      </div>
      {actions && <div className="ds-section-actions">{actions}</div>}
    </div>
  );
};

export interface StatCardProps {
  label: string;
  /** Pre-formatted value ("12", "86%", "3h 20m"). Rendered with tabular numerals. */
  value: ReactNode;
  /** Change vs a reference, WITH words: direction is shown by arrow + text, not colour alone. */
  trend?: { direction: 'up' | 'down' | 'flat'; text: string; /** is "up" good? default true */ goodWhenUp?: boolean };
  hint?: ReactNode;
  icon?: ReactNode;
  loading?: boolean;
  className?: string;
}

export const StatCard = ({ label, value, trend, hint, icon, loading, className }: StatCardProps) => {
  const good = trend && (trend.direction === 'flat' ? null : (trend.direction === 'up') === (trend.goodWhenUp ?? true));
  return (
    <div className={cx('ds-stat', className)} aria-busy={loading || undefined}>
      <div className="ds-stat-top">
        <span className="ds-stat-label">{label}</span>
        {icon && (
          <span className="ds-stat-icon" aria-hidden="true">
            {icon}
          </span>
        )}
      </div>
      {loading ? <Skeleton width="40%" height="1.75rem" /> : <div className="ds-stat-value ds-tabular">{value}</div>}
      {!loading && trend && (
        <div className={cx('ds-stat-trend', good === true && 'is-good', good === false && 'is-bad')}>
          {trend.direction === 'up' ? <ArrowUp size={12} aria-hidden="true" /> : trend.direction === 'down' ? <ArrowDown size={12} aria-hidden="true" /> : <Minus size={12} aria-hidden="true" />}
          <span>{trend.text}</span>
        </div>
      )}
      {!loading && hint && <div className="ds-stat-hint">{hint}</div>}
    </div>
  );
};

export interface FilterBarProps {
  /** Usually a SearchInput. */
  search?: ReactNode;
  /** Select/Tabs/toggles. */
  children?: ReactNode;
  /** Right side (view switch, export). */
  actions?: ReactNode;
  /** Number of active filters; > 0 shows the clear button and a count. */
  activeCount?: number;
  onClear?: () => void;
  /** Accessible name of the filter region. */
  label?: string;
  className?: string;
}

export const FilterBar = ({ search, children, actions, activeCount = 0, onClear, label = 'Filters', className }: FilterBarProps) => (
  <div role="search" aria-label={label} className={cx('ds-filterbar', className)}>
    {search && <div className="ds-filterbar-search">{search}</div>}
    {children && <div className="ds-filterbar-filters">{children}</div>}
    {activeCount > 0 && onClear && (
      <button type="button" className="ds-filterbar-clear" onClick={onClear}>
        Clear filters ({activeCount})
      </button>
    )}
    {actions && <div className="ds-filterbar-actions">{actions}</div>}
  </div>
);

const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');

export interface AvatarProps {
  /** Full name: used for initials and the accessible name. */
  name: string;
  src?: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

export const Avatar = ({ name, src, size = 'md', className }: AvatarProps) =>
  src ? (
    <img className={cx('ds-avatar', `ds-avatar-${size}`, className)} src={src} alt={name} />
  ) : (
    <span className={cx('ds-avatar', `ds-avatar-${size}`, className)} role="img" aria-label={name}>
      {initials(name) || '?'}
    </span>
  );
