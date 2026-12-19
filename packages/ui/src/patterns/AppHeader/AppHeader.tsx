import { useId, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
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
  /**
   * Text of the word mark (application name) and its link target. `logo` is an image shown before the text
   * (#254): decorative (`alt=""`), because the text already names the link; `width` and `height` are its size in CSS
   * pixels, kept as attributes so the header does not shift while the image loads (CLS).
   */
  brand: { label: string; href: string; logo?: { src: string; width: number; height: number } };
  /** Name of the main navigation landmark, e.g. "Hlavní navigace". */
  navigationLabel: string;
  navItems: NavItem[];
  /** "Přeskočit na obsah": the first focusable element of every page (WCAG 2.4.1). */
  skipLinkLabel: string;
  /** Right side: user menu, sign-in button. */
  actions?: ReactNode;
  /**
   * On a narrow header (below 48rem) the navigation and the actions collapse behind one disclosure button (#61,
   * design system AppHeader). `label` is its visible text ("Menu"), `name` its accessible name ("Menu: navigace a
   * účet"). Without it the navigation wraps under the word mark as before.
   */
  mobileMenu?: { label: string; name: string };
}

/**
 * Application header: skip link, word mark, main navigation, actions. Navy surface; the active item is marked by
 * an underline in on-navy, not red (red on navy has only ~2.5:1, #19).
 */
export function AppHeader({ brand, navigationLabel, navItems, skipLinkLabel, actions, mobileMenu }: AppHeaderProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !open) return;
    setOpen(false);
    buttonRef.current?.focus();
  };
  // A followed link leaves the page (or the app navigates): the next page starts with the menu closed.
  const onClick = (event: MouseEvent) => {
    if ((event.target as Element).closest('a')) setOpen(false);
  };
  return (
    // #456: the tour's highlight of a target in the header takes the focus colour for navy (Tour.module.css).
    <header className={styles.header} data-tour-surface="navy">
      {/* First focusable element of the page; inside the banner landmark so no content is outside landmarks. */}
      <a href={`#${MAIN_CONTENT_ID}`} className={styles.skipLink}>
        {skipLinkLabel}
      </a>
      {/* Escape closes the open menu from anywhere in it, the button included. */}
      <div className={cx(styles.inner, mobileMenu && styles.collapsible)} onKeyDown={onKeyDown}>
        <a href={brand.href} className={styles.brand}>
          {brand.logo ? (
            <img
              src={brand.logo.src}
              width={brand.logo.width}
              height={brand.logo.height}
              alt=""
              className={styles.brandLogo}
            />
          ) : null}
          {brand.label}
        </a>
        {mobileMenu ? (
          <button
            ref={buttonRef}
            type="button"
            className={styles.menuButton}
            aria-expanded={open}
            aria-controls={panelId}
            aria-label={mobileMenu.name}
            onClick={() => setOpen((value) => !value)}
          >
            {mobileMenu.label}
          </button>
        ) : null}
        {/* display: contents on a wide header (no box of its own); the collapsible panel on a narrow one. */}
        <div id={panelId} className={styles.panel} data-open={open} onClick={onClick}>
          {navItems.length > 0 ? (
            <nav aria-label={navigationLabel} className={styles.nav} data-tour="nav">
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
          ) : null}
          {actions ? <div className={styles.actions}>{actions}</div> : null}
        </div>
      </div>
    </header>
  );
}
