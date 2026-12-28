import { useId, type ComponentProps, type ReactNode } from 'react';
import { Search, X } from '../icons';
import { useFieldProps } from './fieldContext';
import { cx } from './cx';

type Size = 'sm' | 'md' | 'lg';

export interface InputProps extends Omit<ComponentProps<'input'>, 'size'> {
  size?: Size;
  invalid?: boolean;
}

/** Text-like input. Inside <Field> it takes id/aria-* automatically. Pair every standalone input with a label. */
export const Input = ({ size = 'md', invalid: invalidProp, className, ...rest }: InputProps) => {
  const f = useFieldProps({ id: rest.id, 'aria-describedby': rest['aria-describedby'], invalid: invalidProp, required: rest.required, disabled: rest.disabled });
  return (
    <input
      {...rest}
      id={f.id}
      aria-describedby={f['aria-describedby']}
      aria-invalid={f['aria-invalid']}
      required={f.required}
      disabled={f.disabled}
      className={cx('ds-input', `ds-control-${size}`, f.invalid && 'is-invalid', className)}
    />
  );
};

/** Native date input (Calendar/DatePicker engine is Stage D; this wraps the platform control). */
export const DateInput = (props: Omit<InputProps, 'type'>) => <Input {...props} type="date" className={cx('ds-date', props.className)} />;

export interface TextareaProps extends ComponentProps<'textarea'> {
  invalid?: boolean;
}

export const Textarea = ({ invalid: invalidProp, className, rows = 4, ...rest }: TextareaProps) => {
  const f = useFieldProps({ id: rest.id, 'aria-describedby': rest['aria-describedby'], invalid: invalidProp, required: rest.required, disabled: rest.disabled });
  return (
    <textarea
      {...rest}
      rows={rows}
      id={f.id}
      aria-describedby={f['aria-describedby']}
      aria-invalid={f['aria-invalid']}
      required={f.required}
      disabled={f.disabled}
      className={cx('ds-input', 'ds-textarea', f.invalid && 'is-invalid', className)}
    />
  );
};

export interface SelectProps extends Omit<ComponentProps<'select'>, 'size'> {
  size?: Size;
  invalid?: boolean;
}

/** Native <select> (keyboard, mobile and screen-reader behaviour for free). Children are <option>/<optgroup>. */
export const Select = ({ size = 'md', invalid: invalidProp, className, children, ...rest }: SelectProps) => {
  const f = useFieldProps({ id: rest.id, 'aria-describedby': rest['aria-describedby'], invalid: invalidProp, required: rest.required, disabled: rest.disabled });
  return (
    <select
      {...rest}
      id={f.id}
      aria-describedby={f['aria-describedby']}
      aria-invalid={f['aria-invalid']}
      required={f.required}
      disabled={f.disabled}
      className={cx('ds-input', 'ds-select', `ds-control-${size}`, f.invalid && 'is-invalid', className)}
    >
      {children}
    </select>
  );
};

interface ChoiceProps extends Omit<ComponentProps<'input'>, 'type' | 'children'> {
  label: ReactNode;
  description?: ReactNode;
}

const Choice = ({ type, label, description, className, id, ...rest }: ChoiceProps & { type: 'checkbox' | 'radio' }) => {
  const auto = useId();
  const inputId = id ?? auto;
  const descId = description ? `${inputId}-desc` : undefined;
  return (
    <div className={cx('ds-choice', className)}>
      <input {...rest} id={inputId} type={type} aria-describedby={descId} className="ds-choice-input" />
      <label htmlFor={inputId} className="ds-choice-label">
        {label}
      </label>
      {description && (
        <span id={descId} className="ds-choice-desc">
          {description}
        </span>
      )}
    </div>
  );
};

export const Checkbox = (props: ChoiceProps) => <Choice {...props} type="checkbox" />;
export const Radio = (props: ChoiceProps) => <Choice {...props} type="radio" />;

/** A group of radios under a legend. Give each Radio the same `name`. */
export const RadioGroup = ({ legend, children, className }: { legend: ReactNode; children: ReactNode; className?: string }) => (
  <fieldset className={cx('ds-fieldset', className)}>
    <legend className="ds-field-label">{legend}</legend>
    {children}
  </fieldset>
);

export interface SwitchProps extends Omit<ComponentProps<'input'>, 'type' | 'role' | 'children'> {
  label: ReactNode;
  description?: ReactNode;
}

/** On/off setting that applies immediately (role=switch). Use Checkbox for form values submitted later. */
export const Switch = ({ label, description, className, id, ...rest }: SwitchProps) => {
  const auto = useId();
  const inputId = id ?? auto;
  const descId = description ? `${inputId}-desc` : undefined;
  return (
    <div className={cx('ds-choice', 'ds-switch', className)}>
      <input {...rest} id={inputId} type="checkbox" role="switch" aria-describedby={descId} className="ds-switch-input" />
      <label htmlFor={inputId} className="ds-choice-label">
        {label}
      </label>
      {description && (
        <span id={descId} className="ds-choice-desc">
          {description}
        </span>
      )}
    </div>
  );
};

export interface SearchInputProps extends Omit<ComponentProps<'input'>, 'type' | 'value' | 'onChange' | 'size'> {
  value: string;
  onValueChange: (value: string) => void;
  /** Required accessible name, e.g. "Search tasks". */
  'aria-label': string;
  size?: Size;
}

/** Search box: Escape or the clear button empties it. Debounce in the caller if the search is remote. */
export const SearchInput = ({ value, onValueChange, size = 'md', className, onKeyDown, ...rest }: SearchInputProps) => (
  <div className={cx('ds-search', `ds-control-${size}`, className)}>
    <Search className="ds-search-icon" size={16} aria-hidden="true" />
    <input
      {...rest}
      type="search"
      value={value}
      className="ds-search-input"
      onChange={(e) => onValueChange(e.target.value)}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (e.key === 'Escape' && value) {
          e.preventDefault();
          e.stopPropagation();
          onValueChange('');
        }
      }}
    />
    {value && (
      <button type="button" className="ds-search-clear" aria-label="Clear search" onClick={() => onValueChange('')}>
        <X size={14} aria-hidden="true" />
      </button>
    )}
  </div>
);
