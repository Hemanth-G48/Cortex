import { createContext, useContext } from 'react';

export interface FieldContextValue {
  id: string;
  /** space-separated ids of the help and error text, when present */
  describedBy?: string;
  invalid: boolean;
  required: boolean;
  disabled: boolean;
}

export const FieldContext = createContext<FieldContextValue | null>(null);

/** Props a control inherits from the surrounding <Field>. Explicit props on the control win. */
export const useFieldProps = (own: { id?: string; 'aria-describedby'?: string; invalid?: boolean; required?: boolean; disabled?: boolean }) => {
  const f = useContext(FieldContext);
  const describedBy = [own['aria-describedby'], f?.describedBy].filter(Boolean).join(' ') || undefined;
  const invalid = own.invalid ?? f?.invalid ?? false;
  return {
    id: own.id ?? f?.id,
    'aria-describedby': describedBy,
    'aria-invalid': invalid || undefined,
    required: own.required ?? (f?.required || undefined),
    disabled: own.disabled ?? (f?.disabled || undefined),
    invalid,
  };
};
