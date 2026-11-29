import { useId } from 'react';
import { Icon } from '../../internal/Icon';
import { cx } from '../../internal/cx';
import field from '../Field/Field.module.css';
import styles from './DateField.module.css';

export interface DateFieldProps {
  /** Visible label, linked to the input. */
  label: string;
  /** Local calendar day, YYYY-MM-DD; '' = empty. The browser shows it in the user's locale. */
  value: string;
  onChange: (value: string) => void;
  /** Hint under the field, linked by aria-describedby. */
  description?: string;
  /** Error text: the field becomes invalid and the text is announced (role=alert) and linked. */
  errorMessage?: string;
  min?: string;
  max?: string;
  name?: string;
  id?: string;
  isRequired?: boolean;
  isDisabled?: boolean;
  className?: string;
}

/**
 * Day picker over the native `<input type="date">`: the browser's own calendar and keyboard entry, localised by the
 * browser, and no date library in the route's JavaScript. The value is a local day; the API gets UTC instants through
 * `toUtcDayRange` / `dayRangeToUtc` (R11).
 */
export function DateField({
  label,
  value,
  onChange,
  description,
  errorMessage,
  min,
  max,
  name,
  id,
  isRequired,
  isDisabled,
  className,
}: DateFieldProps) {
  const fallbackId = useId();
  const inputId = id ?? fallbackId;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const describedBy = [description ? hintId : null, errorMessage ? errorId : null].filter(Boolean).join(' ');
  return (
    <div className={cx(field.field, className)}>
      <label htmlFor={inputId} className={field.label}>
        {label}
        {isRequired ? (
          <span className={field.required} aria-hidden="true">
            *
          </span>
        ) : null}
      </label>
      <input
        id={inputId}
        name={name}
        type="date"
        value={value}
        min={min}
        max={max}
        required={isRequired}
        disabled={isDisabled}
        aria-invalid={errorMessage ? true : undefined}
        aria-describedby={describedBy || undefined}
        className={cx(field.control, styles.input)}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      {description ? (
        <p id={hintId} className={field.description}>
          {description}
        </p>
      ) : null}
      {errorMessage ? (
        <p id={errorId} role="alert" className={field.error}>
          <Icon name="danger" />
          {errorMessage}
        </p>
      ) : null}
    </div>
  );
}
