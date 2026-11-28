import { Button as AriaButton, ProgressBar, type ButtonProps as AriaButtonProps } from 'react-aria-components';
import type { ReactNode } from 'react';
import { cx } from '../../internal/cx';
import styles from './Button.module.css';

export type ButtonVariant = 'primary' | 'accent' | 'secondary' | 'quiet';

export interface ButtonProps extends Omit<AriaButtonProps, 'className' | 'style' | 'children'> {
  /** primary = navy (default), accent = red (one main call to action per screen), secondary = outlined, quiet = text. */
  variant?: ButtonVariant;
  children: ReactNode;
  /** Accessible name of the progress indicator shown while `isPending` (from the text catalogue). */
  pendingLabel?: string;
  className?: string;
}

/** Button over React Aria `Button`: keyboard, press and focus-visible handling; target at least 44 px. */
export function Button({ variant = 'primary', children, pendingLabel, className, isPending, ...props }: ButtonProps) {
  return (
    <AriaButton {...props} isPending={isPending} className={cx(styles.button, styles[variant], className)}>
      {isPending ? (
        <>
          <ProgressBar aria-label={pendingLabel} isIndeterminate className={styles.spinner} />
          <span className={styles.pendingText}>{children}</span>
        </>
      ) : (
        children
      )}
    </AriaButton>
  );
}
