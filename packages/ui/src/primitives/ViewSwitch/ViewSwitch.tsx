import { cx } from '../../internal/cx';
import styles from './ViewSwitch.module.css';

export interface ViewSwitchProps {
  /** Name of the whole switch (from the text catalogue). */
  label: string;
  value: string;
  options: readonly { id: string; label: string }[];
  onChange: (value: string) => void;
  className?: string | undefined;
}

/**
 * Changes how something is shown, not the thing: one named group of toggle buttons (`aria-pressed`), each reached by
 * Tab and pressed by Enter or Space.
 */
export function ViewSwitch({ label, value, options, onChange, className }: ViewSwitchProps) {
  return (
    <div role="group" aria-label={label} className={cx(styles.switch, className)}>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={option.id === value}
          className={styles.option}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
