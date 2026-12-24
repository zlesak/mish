import {
  FieldError,
  Input,
  Label,
  Text,
  TextArea,
  TextField as AriaTextField,
  type TextFieldProps as AriaTextFieldProps,
} from 'react-aria-components';
import { Icon } from '../../internal/Icon';
import { cx } from '../../internal/cx';
import styles from '../Field/Field.module.css';

export interface TextFieldProps extends Omit<AriaTextFieldProps, 'className' | 'style' | 'children'> {
  /** Visible label, linked to the input (WCAG 1.3.1, 3.3.2). */
  label: string;
  /** Hint under the field, linked by aria-describedby. */
  description?: string;
  /** Error text shown and linked when the field is invalid (KD-02: built from `code` + `params` by the caller). */
  errorMessage?: string;
  placeholder?: string;
  className?: string;
  /** A field of several lines: Enter starts a new one, and the reader may make the field taller. */
  multiline?: boolean;
  /** Lines shown by a multiline field before it scrolls. */
  rows?: number;
  /** What a touch keyboard capitalises; React Aria passes it on to the input, its props do not name it. */
  autoCapitalize?: 'off' | 'none' | 'on' | 'sentences' | 'words' | 'characters';
}

/** Text input with a linked label, hint and error over React Aria `TextField`. */
export function TextField({
  label,
  description,
  errorMessage,
  placeholder,
  className,
  multiline,
  rows = 3,
  ...props
}: TextFieldProps) {
  return (
    <AriaTextField {...props} validationBehavior="aria" className={cx(styles.field, className)}>
      <Label className={styles.label}>
        {label}
        {props.isRequired ? (
          <span className={styles.required} aria-hidden="true">
            *
          </span>
        ) : null}
      </Label>
      {multiline ? (
        <TextArea className={cx(styles.control, styles.lines)} placeholder={placeholder} rows={rows} />
      ) : (
        <Input className={styles.control} placeholder={placeholder} />
      )}
      {description ? (
        <Text slot="description" className={styles.description}>
          {description}
        </Text>
      ) : null}
      <FieldError className={styles.error}>
        <Icon name="danger" />
        {errorMessage}
      </FieldError>
    </AriaTextField>
  );
}
