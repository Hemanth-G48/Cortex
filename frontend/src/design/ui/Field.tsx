import { useId, type ReactNode } from 'react';
import { FieldContext } from './fieldContext';
import { cx } from './cx';

export interface FieldProps {
  label: ReactNode;
  /** Help text under the control. Linked with aria-describedby. */
  help?: ReactNode;
  /** Error text. Presence marks the control invalid (aria-invalid) and is announced politely. */
  error?: ReactNode;
  required?: boolean;
  disabled?: boolean;
  /** Visually hide the label (it stays for screen readers). */
  hideLabel?: boolean;
  className?: string;
  /** One control: Input, Textarea, Select, DateInput, SearchInput. */
  children: ReactNode;
}

/** Label + control + help/error wiring. The control reads id, aria-describedby, aria-invalid from here. */
export const Field = ({ label, help, error, required, disabled, hideLabel, className, children }: FieldProps) => {
  const base = useId();
  const helpId = help ? `${base}-help` : undefined;
  const errorId = error ? `${base}-error` : undefined;
  const describedBy = [helpId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <FieldContext.Provider value={{ id: base, describedBy, invalid: Boolean(error), required: Boolean(required), disabled: Boolean(disabled) }}>
      <div className={cx('ds-field', className)}>
        <label htmlFor={base} className={cx('ds-field-label', hideLabel && 'ds-sr-only')}>
          {label}
          {required && (
            <span className="ds-field-required" aria-hidden="true">
              {' '}*
            </span>
          )}
        </label>
        {children}
        {help && (
          <p id={helpId} className="ds-field-help">
            {help}
          </p>
        )}
        {error && (
          <p id={errorId} className="ds-field-error" role="status">
            {error}
          </p>
        )}
      </div>
    </FieldContext.Provider>
  );
};
