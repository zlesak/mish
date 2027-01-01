import { useId, type ReactNode } from 'react';
import styles from './Editor.module.css';

/** What the form's fields carry so a finding can send the keyboard to them (check.ts `focusCandidates`). */
export const FIELD_ATTRIBUTE = 'data-field';

const FOCUSABLE =
  'input:not([disabled]), textarea:not([disabled]), button:not([disabled]), select:not([disabled]), [tabindex="0"]';

/** Focuses the first field of the first pointer in `candidates` that exists under `root`; true when one took the focus. */
export function focusField(root: ParentNode, candidates: readonly string[]): boolean {
  for (const pointer of candidates) {
    const holder = root.querySelector<HTMLElement>(`[${FIELD_ATTRIBUTE}="${pointer.replace(/["\\]/g, '\\$&')}"]`);
    if (!holder) continue;
    const target = holder.hasAttribute('tabindex') ? holder : holder.querySelector<HTMLElement>(FOCUSABLE);
    if (!target) continue;
    target.focus();
    target.scrollIntoView?.({ block: 'center' });
    return true;
  }
  return false;
}

/** Where the keyboard goes when no question is left to take it: the way to add one. */
export const ADD_ANCHOR = 'add-question';
/** The heading of the name and the settings, as a place to go to. */
export const BASICS = 'basics';

/**
 * Characters a number field takes: enough that a value over the limit stays visible and gets its message from the
 * check (a pasted "1000" points was cut to a valid "100" by maxLength 3, DEVCR-M3-8 N2), still a bound on the input.
 */
export const NUMBER_INPUT_MAX = 6;

export function Field({ pointer, children }: { pointer: string; children: ReactNode }) {
  return <div {...{ [FIELD_ATTRIBUTE]: pointer }}>{children}</div>;
}

export interface TextAreaProps {
  pointer: string;
  label: string;
  description?: string;
  errorMessage?: string;
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
  rows?: number;
  isRequired?: boolean;
}

/** A multi-line text field (the UI kit's TextField is one line): label, hint and error linked to the control. */
export function TextArea({
  pointer,
  label,
  description,
  errorMessage,
  value,
  onChange,
  maxLength,
  rows = 3,
  isRequired,
}: TextAreaProps) {
  const id = useId();
  const hint = `${id}-hint`;
  const error = `${id}-error`;
  const describedBy = [description ? hint : null, errorMessage ? error : null].filter(Boolean).join(' ');
  return (
    <div {...{ [FIELD_ATTRIBUTE]: pointer }} className={styles.fieldset}>
      <label htmlFor={id} className={styles.label}>
        {label}
        {isRequired ? (
          <span className={styles.required} aria-hidden="true">
            *
          </span>
        ) : null}
      </label>
      <textarea
        id={id}
        className={`${styles.control} ${styles.textarea}`}
        rows={rows}
        value={value}
        maxLength={maxLength}
        aria-required={isRequired}
        aria-invalid={errorMessage ? true : undefined}
        aria-describedby={describedBy || undefined}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      {description ? (
        <p id={hint} className={styles.hint}>
          {description}
        </p>
      ) : null}
      {errorMessage ? (
        <p id={error} className={styles.error}>
          {errorMessage}
        </p>
      ) : null}
    </div>
  );
}

export interface NativeSelectProps {
  pointer: string;
  label: string;
  description?: string;
  errorMessage?: string | undefined;
  /** Shown while nothing is chosen (an empty first option); omitted when a choice is always made. */
  placeholder?: string;
  options: readonly { id: string; label: string }[];
  /** The chosen id, '' for none. */
  value: string;
  onChange: (id: string) => void;
  isDisabled?: boolean;
}

/**
 * A native `<select>`, as the board KvizEditor draws it: the list of a texture's areas is long and a
 * phone gives it its own picker. (The UI kit's Select is a React Aria listbox; its popover stack is ~45 kB of shared
 * JavaScript the editor route has no room for within the 270 kB row of nfr.md.)
 */
export function NativeSelect({
  pointer,
  label,
  description,
  errorMessage,
  placeholder,
  options,
  value,
  onChange,
  isDisabled,
}: NativeSelectProps) {
  const id = useId();
  const hint = `${id}-hint`;
  const error = `${id}-error`;
  const describedBy = [description ? hint : null, errorMessage ? error : null].filter(Boolean).join(' ');
  return (
    <div {...{ [FIELD_ATTRIBUTE]: pointer }} className={styles.fieldset}>
      <label htmlFor={id} className={styles.label}>
        {label}
      </label>
      <select
        id={id}
        className={styles.control}
        value={value}
        disabled={isDisabled}
        aria-invalid={errorMessage ? true : undefined}
        aria-describedby={describedBy || undefined}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {placeholder === undefined ? null : <option value="">{placeholder}</option>}
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
      {description ? (
        <p id={hint} className={styles.hint}>
          {description}
        </p>
      ) : null}
      {errorMessage ? (
        <p id={error} className={styles.error}>
          {errorMessage}
        </p>
      ) : null}
    </div>
  );
}
