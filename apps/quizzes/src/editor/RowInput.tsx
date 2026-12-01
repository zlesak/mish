import { Field } from './fields';
import styles from './Editor.module.css';

export interface RowInputProps {
  pointer: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  /** The finding's sentence when this field is the one at fault (shown after a refused save). */
  errorMessage?: string | undefined;
}

/** A text field inside a row: no visible label (the row says what it is), the label is its accessible name. */
export function RowInput({ pointer, label, value, onChange, maxLength, errorMessage }: RowInputProps) {
  return (
    <Field pointer={pointer}>
      <input
        type="text"
        className={styles.control}
        aria-label={label}
        value={value}
        maxLength={maxLength}
        aria-invalid={errorMessage ? true : undefined}
        title={errorMessage}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </Field>
  );
}
