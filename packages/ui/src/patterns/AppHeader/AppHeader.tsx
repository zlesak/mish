import type { ReactNode } from 'react';
import { cx } from '../../internal/cx';
import { MAIN_CONTENT_ID } from '../Page/ids';
import styles from './AppHeader.module.css';

export interface NavItem {
  id: string;
  label: string;
  href: string;
  /** The page the user is on: `aria-current="page"` and a non-colour marker (underline). */
  isCurrent?: boolean;
}

export interface AppHeaderProps {
  /** Text of the word mark (application name) and its link target. */
  brand: { label: string; href: string };
  /** Name of the main navigation landmark, e.g. "Hlavní navigace". */
  navigationLabel: string;
  navItems: NavItem[];
  /** "Přeskočit na obsah": the first focusable element of every page (WCAG 2.4.1). */
  skipLinkLabel: string;
  /** Right side: user menu, sign-in button. */
  actions?: ReactNode;
}

/**
 * Application header: skip link, word mark, main navigation, actions. Navy surface; the active item is marked by
 * an underline in on-navy, not red (red on navy has only ~2.5:1, #19).
 */
export function AppHeader({ brand, navigationLabel, navItems, skipLinkLabel, actions }: AppHeaderProps) {
  return (
    <header className={styles.header}>
      {/* First focusable element of the page; inside the banner landmark so no content is outside landmarks. */}
      <a href={`#${MAIN_CONTENT_ID}`} className={styles.skipLink}>
        {skipLinkLabel}
      </a>
      <div className={styles.inner}>
        <a href={brand.href} className={styles.brand}>
          {brand.label}
        </a>
        <nav aria-label={navigationLabel} className={styles.nav}>
          <ul className={styles.navList}>
            {navItems.map((item) => (
              <li key={item.id}>
                <a
                  href={item.href}
                  aria-current={item.isCurrent ? 'page' : undefined}
                  className={cx(styles.navLink, item.isCurrent && styles.current)}
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        {actions ? <div className={styles.actions}>{actions}</div> : null}
      </div>
    </header>
  );
}
