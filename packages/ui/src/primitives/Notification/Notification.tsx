import type { ReactNode } from 'react';
import { Icon, type Tone } from '../../internal/Icon';
import { cx } from '../../internal/cx';
import styles from './Notification.module.css';

export type NotificationTone = Tone;

export interface NotificationProps {
  tone?: NotificationTone;
  title: string;
  children?: ReactNode;
  /**
   * Live region politeness. Default: `assertive` (role="alert") for danger and warning, `polite` (role="status")
   * for info and success (old system finding G-6). The region must exist before its text changes to be announced.
   */
  live?: 'polite' | 'assertive' | 'off';
  /** Optional action (e.g. "Try again" button). */
  action?: ReactNode;
}

const defaultLive = (tone: NotificationTone) => (tone === 'danger' || tone === 'warning' ? 'assertive' : 'polite');

/** Inline status message with `aria-live` (WCAG 4.1.3). Tone is carried by icon shape and text, not colour alone. */
export function Notification({ tone = 'info', title, children, live, action }: NotificationProps) {
  const politeness = live ?? defaultLive(tone);
  const role = politeness === 'assertive' ? 'alert' : politeness === 'polite' ? 'status' : undefined;
  return (
    <div role={role} aria-live={politeness} aria-atomic="true" className={cx(styles.notification, styles[tone])}>
      <Icon name={tone} className={styles.icon} />
      <div className={styles.content}>
        <p className={styles.title}>{title}</p>
        {children ? <div className={styles.body}>{children}</div> : null}
      </div>
      {action ? <div className={styles.action}>{action}</div> : null}
    </div>
  );
}
