import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { cx } from '../../internal/cx';
import { Icon } from '../../internal/Icon';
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
   * On a narrow header (below 40rem, #655) the navigation and the actions give way to one button. `label` is its visible
   * text (the current module, "Menu"), `name` its accessible name (it starts with the label). `load` fetches the sheet
   * the button opens and resolves to what renders it; the header keeps it open until `close`. When it does not arrive,
   * the button opens the navigation and the actions under the header instead. Without `phoneMenu` they stay in the row.
   */
  phoneMenu?: {
    label: string;
    name: string;
    load: () => Promise<(close: () => void) => ReactNode>;
  };
}

/** Scrolling up this far brings the header back (not every jitter of a finger). */
const SHOW_AFTER_UP_PX = 48;

/**
 * Marks the header `data-away` while the page is scrolled down, until a short scroll up (#655). Whether that moves it
 * out of sight is the stylesheet's decision: only on a narrow window, never while it holds the keyboard.
 */
function useAwayOnScroll(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    let last = window.scrollY;
    let up = 0;
    const onScroll = () => {
      const header = ref.current;
      if (!header) return;
      const y = Math.max(0, window.scrollY);
      const moved = y - last;
      last = y;
      up = moved < 0 ? up - moved : 0;
      if (y <= header.offsetHeight || up > SHOW_AFTER_UP_PX) header.removeAttribute('data-away');
      else if (moved > 0) header.setAttribute('data-away', '');
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [ref]);
}

/** The loaded sheet (its renderer comes in props, so no component is created during render). */
function Sheet({ render, close }: { render: (close: () => void) => ReactNode; close: () => void }) {
  return render(close);
}

/**
 * Application header: skip link, word mark, main navigation, actions. Navy surface; the active item is marked by
 * an underline in on-navy, not red (red on navy has only ~2.5:1, #19).
 */
export function AppHeader({ brand, navigationLabel, navItems, skipLinkLabel, actions, phoneMenu }: AppHeaderProps) {
  // The panel in the header: the way to the menu when the sheet's code did not arrive.
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sheet, setSheet] = useState<((close: () => void) => ReactNode) | null>(null);
  const loadingRef = useRef(false);
  const panelId = useId();
  const headerRef = useRef<HTMLElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  useAwayOnScroll(headerRef);
  const close = () => {
    setSheet(null);
    buttonRef.current?.focus();
  };
  const openSheet = () => {
    if (!phoneMenu || loadingRef.current) return;
    loadingRef.current = true;
    phoneMenu.load().then(
      (render) => {
        loadingRef.current = false;
        setSheet(() => render);
      },
      (error: unknown) => {
        console.error('phone menu failed to load', error);
        loadingRef.current = false;
        setFailed(true);
        setOpen(true);
      },
    );
  };
  // A header that grew wide (a phone turned to its side) has no button: the sheet would belong to nothing.
  const expanded = sheet !== null || open;
  useEffect(() => {
    const button = buttonRef.current;
    if (!expanded || !button || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      if (button.getClientRects().length > 0) return;
      setSheet(null);
      setOpen(false);
    });
    observer.observe(button);
    return () => observer.disconnect();
  }, [expanded]);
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
    <header ref={headerRef} className={styles.header} data-tour-surface="navy">
      {/* First focusable element of the page; inside the banner landmark so no content is outside landmarks. */}
      <a href={`#${MAIN_CONTENT_ID}`} className={styles.skipLink}>
        {skipLinkLabel}
      </a>
      {/* Escape closes the open menu from anywhere in it, the button included. */}
      <div className={cx(styles.inner, phoneMenu && styles.collapsible)} onKeyDown={onKeyDown}>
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
        {phoneMenu ? (
          // The tour points at the account and at the navigation: on a phone both are behind this button.
          <span className={styles.phoneMenu} data-tour="account">
            <button
              ref={buttonRef}
              type="button"
              className={styles.menuButton}
              aria-haspopup={failed ? undefined : 'dialog'}
              aria-expanded={expanded}
              aria-controls={failed ? panelId : undefined}
              aria-label={phoneMenu.name}
              data-tour="nav"
              onPointerEnter={() => void phoneMenu.load().catch(() => undefined)}
              onClick={(event) => {
                // Safari gives a clicked button no focus: the sheet returns it to what had it.
                event.currentTarget.focus();
                if (failed) setOpen((value) => !value);
                else openSheet();
              }}
            >
              <span className={styles.menuLabel}>{phoneMenu.label}</span>
              <Icon name="menu" />
            </button>
          </span>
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
      {sheet ? <Sheet render={sheet} close={close} /> : null}
    </header>
  );
}
