import type { Ref } from 'react';
import { Icon } from '../../internal/Icon';
import styles from './Chip.module.css';

export interface ChipProps {
  label: string;
  /** Accessible name of the remove button, e.g. "Odebrat filtr Moje" (from the text catalogue). Required with `onRemove`. */
  removeLabel?: string;
  /** Shows the × button. */
  onRemove?: () => void;
  /** The remove button, so a parent can move focus when chips change. */
  removeRef?: Ref<HTMLButtonElement>;
}

/** Label pill, optionally removable (active filters in the filter bar, #91). Native button, 44 px hit area. */
export function Chip({ label, removeLabel, onRemove, removeRef }: ChipProps) {
  return (
    <span className={styles.chip}>
      <span className={styles.label}>{label}</span>
      {onRemove ? (
        <button ref={removeRef} type="button" className={styles.remove} aria-label={removeLabel} onClick={onRemove}>
          <Icon name="close" />
        </button>
      ) : null}
    </span>
  );
}
