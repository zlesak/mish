import { useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { cx } from '../../internal/cx';
import styles from './Checkbox.module.css';

export interface CheckboxProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'className' | 'style' | 'onChange' | 'children'
> {
  /** Visible label; clicking it toggles the box (WCAG 1.3.1, 2.5.3). */
  label: string;
  /** Hint under the label, linked by aria-describedby. */
  description?: string;
  /** What is said about the box (a confirmation), between the label and the hint; not part of the description. */
  note?: ReactNode;
  /** Called with the new state. */
  onChange?: (checked: boolean) => void;
  className?: string;
}

/** Native checkbox whose whole row is its target (44 px for touch). Uncontrolled (`defaultChecked`) or controlled (`checked`). */
export function Checkbox({ label, description, note, onChange, className, id, ...input }: CheckboxProps) {
  const fallbackId = useId();
  const inputId = id ?? fallbackId;
  const hintId = `${inputId}-hint`;
  return (
    <div className={cx(styles.checkbox, className)}>
      <input
        {...input}
        id={inputId}
        type="checkbox"
        className={styles.input}
        aria-describedby={description ? hintId : undefined}
        onChange={(event) => onChange?.(event.currentTarget.checked)}
      />
      <label htmlFor={inputId} className={styles.label}>
        {label}
      </label>
      {note ? <div className={styles.note}>{note}</div> : null}
      {description ? (
        <p id={hintId} className={styles.description}>
          {description}
        </p>
      ) : null}
    </div>
  );
}
