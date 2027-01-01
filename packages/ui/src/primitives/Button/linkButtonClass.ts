import { cx } from '../../internal/cx';
import type { ButtonVariant } from './Button';
import styles from './Button.module.css';

/**
 * Classes of a link that looks like a button, for `<a>` or the router's `<Link>`: it leads somewhere, so it stays a
 * link. No React Aria code comes with it.
 */
export function linkButtonClass(variant: Exclude<ButtonVariant, 'icon'> = 'primary', className?: string): string {
  return cx(styles.button, styles[variant], className);
}
