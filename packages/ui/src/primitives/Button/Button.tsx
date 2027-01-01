import { Button as AriaButton, ProgressBar, type ButtonProps as AriaButtonProps } from 'react-aria-components';
import { useEffect, useRef, type ReactNode } from 'react';
import { dropDanglingAnnouncements } from '../../internal/announcer';
import { cx } from '../../internal/cx';
import styles from './Button.module.css';

export type ButtonVariant = 'primary' | 'accent' | 'secondary' | 'quiet' | 'icon';

export interface ButtonProps extends Omit<AriaButtonProps, 'className' | 'style' | 'children'> {
  /** primary = navy (default), accent = red (one main call to action per screen), secondary = outlined, quiet = text, icon = quiet square with an icon alone (needs `aria-label`). */
  variant?: ButtonVariant;
  children: ReactNode;
  /** Accessible name of the progress indicator shown while `isPending` (from the text catalogue). */
  pendingLabel?: string;
  className?: string;
}

/** Button over React Aria `Button`: keyboard, press and focus-visible handling; 40 px (quiet 32), 44 px for touch. */
export function Button({ variant = 'primary', children, pendingLabel, className, isPending, ...props }: ButtonProps) {
  useNoDanglingPendingAnnouncement(isPending);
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

/**
 * React Aria announces a focused button's pending state by reference to the button (and its progress bar). Once the
 * progress bar or the button is gone – the pending state ended, the form was replaced after a save, a dialog closed –
 * the announcement would name nothing (#386, axe `role-img-alt`); it is dropped then. Only a button that has been
 * pending does this.
 */
function useNoDanglingPendingAnnouncement(isPending: boolean | undefined): void {
  const wasPendingRef = useRef(false);
  useEffect(() => {
    if (isPending) wasPendingRef.current = true;
    else if (wasPendingRef.current) dropDanglingAnnouncements();
  }, [isPending]);
  useEffect(
    () => () => {
      if (wasPendingRef.current) dropDanglingAnnouncements();
    },
    [],
  );
}
