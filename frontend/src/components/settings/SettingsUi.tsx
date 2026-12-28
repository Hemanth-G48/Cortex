import { useEffect, type ReactNode } from 'react';
import { Button, SectionHeader } from '../../design/ui';
import { TriangleAlert } from '../../design/icons';
import './settings-ui.css';

/** A titled card on a settings tab. `level` 2 is the section heading under the hub's h1. */
export const SettingsSection = ({ title, description, actions, badges, children }: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  badges?: ReactNode;
  children?: ReactNode;
}) => (
  <section className="st-section" aria-label={title}>
    <SectionHeader title={title} description={description} actions={(badges || actions) ? <div className="st-section-badges">{badges}{actions}</div> : undefined} />
    {children && <div className="st-body">{children}</div>}
  </section>
);

/** One setting: label and help on the left, the control (and its status) on the right. */
export const SettingsRow = ({ label, htmlFor, description, children }: {
  label: ReactNode;
  htmlFor?: string;
  description?: ReactNode;
  children: ReactNode;
}) => (
  <div className="st-row">
    <div className="st-row-text">
      {htmlFor ? <label htmlFor={htmlFor} className="st-row-label">{label}</label> : <div className="st-row-label">{label}</div>}
      {description && <p className="st-row-desc">{description}</p>}
    </div>
    <div className="st-row-control">{children}</div>
  </div>
);

/** Single choice shown as one segmented control (toggle buttons in a labelled group). */
export const Segmented = <T extends string>({ label, value, options, onChange, disabled }: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; hint?: string }[];
  onChange: (next: T) => void;
  disabled?: boolean;
}) => (
  <div className="st-seg" role="group" aria-label={label}>
    {options.map((o) => (
      <button
        key={o.value}
        type="button"
        className="st-seg-btn"
        aria-pressed={value === o.value}
        title={o.hint}
        disabled={disabled}
        onClick={() => onChange(o.value)}
      >
        {o.label}
      </button>
    ))}
  </div>
);

/**
 * Warn before the tab or window is closed while a form holds unsaved edits.
 * shortcut: the app uses BrowserRouter (no data router), so in-app navigation cannot be blocked from a page; see CR-H1-1.
 */
export function useUnsavedGuard(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
}

/** Sticky save bar: only visible while there is something to save. The warning icon plus text carries the state, not colour alone. */
export const SaveBar = ({ dirty, saving, onSave, onDiscard, saveLabel = 'Save changes', message = 'You have unsaved changes' }: {
  dirty: boolean;
  saving?: boolean;
  onSave: () => void;
  onDiscard: () => void;
  saveLabel?: string;
  message?: string;
}) => {
  useUnsavedGuard(dirty);
  if (!dirty) return null;
  return (
    <div className="st-savebar" role="region" aria-label="Unsaved changes">
      <span className="st-savebar-msg"><TriangleAlert size={16} aria-hidden="true" />{message}</span>
      <Button variant="ghost" onClick={onDiscard} disabled={saving}>Discard</Button>
      <Button variant="primary" loading={saving} onClick={onSave}>{saveLabel}</Button>
    </div>
  );
};
