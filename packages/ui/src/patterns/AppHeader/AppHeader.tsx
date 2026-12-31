import {
  Component,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { cx } from '../../internal/cx';
import { Icon } from '../../internal/Icon';
import { noteFailedLoad } from '../LazySection/lazyRetry';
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
   * the button opens and resolves to what renders it; the header keeps it open until `close`. When it does not arrive
   * or cannot be rendered, the button opens the navigation and the actions under the header instead. `loadingLabel` is
   * said while a slow load runs. Without `phoneMenu` they stay in the row. Without a `label` the menu is compact: the
   * button is the icon alone, what of the actions has `data-phone-keep` stays in the row before it, and the button is
   * no target of the tour.
   */
  phoneMenu?: {
    label?: string;
    name: string;
    loadingLabel: string;
    load: () => Promise<(close: () => void) => ReactNode>;
  };
}

/** A load that takes longer is shown on the button and said. */
const SLOW_MS = 500;

/** A load that takes longer yet is not waited for: the panel opens instead. */
const GIVE_UP_MS = 5_000;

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
      // Past the end (a bounce) counts as the end: the way back from there is no scroll up.
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const y = Math.max(0, max > 0 ? Math.min(window.scrollY, max) : window.scrollY);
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

/**
 * The header's height for what sticks under it and for anchors (`--header-row`; the stylesheet's own value assumes one
 * row of default text). The open panel is not part of it: it is watched again once that closes, as the header may have
 * changed under it and keep that size, with no report to tell it (#703).
 *
 * The height is the report's own, nothing is measured (#700): reading a size lays the page out, in WebKit also while a
 * stylesheet is on its way, and a header just reported without a box would get one in the same frame (the page then
 * reports a "ResizeObserver loop" error). The next report brings the height, before the header is painted.
 */
function useHeaderHeight(ref: RefObject<HTMLElement | null>, panelOpen: boolean) {
  useLayoutEffect(() => () => void document.documentElement.style.removeProperty('--header-row'), []);
  // Before the first paint: the first report then belongs to the first frame.
  useLayoutEffect(() => {
    const header = ref.current;
    if (!header || panelOpen || typeof ResizeObserver === 'undefined') return undefined;
    const root = document.documentElement;
    const observer = new ResizeObserver((entries) => {
      const height = Math.round(entries.at(-1)?.borderBoxSize[0]?.blockSize ?? 0);
      if (!height || header.querySelector('[data-open="true"]')) return;
      if (root.style.getPropertyValue('--header-row') !== `${height}px`)
        root.style.setProperty('--header-row', `${height}px`);
    });
    observer.observe(header);
    return () => observer.disconnect();
  }, [ref, panelOpen]);
}

/** The loaded sheet (its renderer comes in props, so no component is created during render). */
function Sheet({ render, close }: { render: (close: () => void) => ReactNode; close: () => void }) {
  return render(close);
}

/**
 * A sheet that throws must not take the page with it: after a failed load the bundler may answer with a module whose
 * dependency is missing, which shows only when it renders.
 */
class SheetBoundary extends Component<{ onError: (error: unknown) => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    this.props.onError(error);
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * Application header: skip link, word mark, main navigation, actions. The stage's colour in both modes; the active item
 * is marked by an underline in on-stage, not red (red on it has only ~2.5:1, #19).
 */
export function AppHeader({ brand, navigationLabel, navItems, skipLinkLabel, actions, phoneMenu }: AppHeaderProps) {
  // The panel in the header: the way to the menu when the sheet's code did not arrive.
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [sheet, setSheet] = useState<((close: () => void) => ReactNode) | null>(null);
  const [loading, setLoading] = useState(false);
  const [slow, setSlow] = useState(false);
  const loadingRef = useRef(false);
  // Read where the state of the last render is too old: a load on hover may fail while one on click runs.
  const failedRef = useRef(false);
  const widenedRef = useRef(false);
  const panelId = useId();
  const headerRef = useRef<HTMLElement>(null);
  const brandRef = useRef<HTMLAnchorElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  useAwayOnScroll(headerRef);
  useHeaderHeight(headerRef, open);
  // The page under the header stays where it is (the button itself is in sight).
  const focusButton = () => buttonRef.current?.focus({ preventScroll: true });
  const close = () => {
    setSheet(null);
    focusButton();
  };
  // Never back from here: what a later load answers with cannot be trusted.
  const giveUp = (error: unknown) => {
    console.error('phone menu failed', error);
    noteFailedLoad(error);
    failedRef.current = true;
    setFailed(true);
  };
  const openPanel = () => {
    setSheet(null);
    setOpen(true);
  };
  const prefetch = () => {
    if (!failedRef.current) phoneMenu?.load().catch(giveUp);
  };
  const openSheet = () => {
    if (!phoneMenu || loadingRef.current) return;
    loadingRef.current = true;
    setLoading(true);
    setSlow(false);
    const done = () => {
      loadingRef.current = false;
      setLoading(false);
    };
    // A file that neither arrives nor fails: the panel opens, and what comes after that does not replace it.
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      done();
      openPanel();
    }, GIVE_UP_MS);
    phoneMenu.load().then(
      (render) => {
        clearTimeout(timer);
        if (late) return;
        done();
        if (failedRef.current) openPanel();
        else setSheet(() => render);
      },
      (error: unknown) => {
        clearTimeout(timer);
        giveUp(error);
        if (late) return;
        done();
        openPanel();
      },
    );
  };
  useEffect(() => {
    if (!loading) return undefined;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, [loading]);
  const busy = loading && slow;
  const compact = phoneMenu !== undefined && phoneMenu.label === undefined;
  // What the button stands for: the panel once that shows or nothing else can, the sheet otherwise.
  const panel = failed || open;
  // A header that grew wide (a phone turned to its side) has no button: the sheet would belong to nothing.
  const expanded = sheet !== null || open;
  useEffect(() => {
    const button = buttonRef.current;
    if (!expanded || !button || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      if (button.getClientRects().length > 0) return;
      widenedRef.current = sheet !== null || document.activeElement === button;
      setSheet(null);
      setOpen(false);
    });
    observer.observe(button);
    return () => observer.disconnect();
  }, [expanded, sheet]);
  // What had the focus is gone with the narrow header: it goes to where the user is in the navigation.
  useEffect(() => {
    if (expanded || !widenedRef.current) return;
    widenedRef.current = false;
    const at = document.activeElement;
    if (at && at !== document.body && at !== buttonRef.current) return;
    const header = headerRef.current;
    const link =
      header?.querySelector<HTMLElement>('nav a[aria-current]') ?? header?.querySelector<HTMLElement>('nav a');
    (link ?? brandRef.current)?.focus({ preventScroll: true });
  }, [expanded]);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !open) return;
    setOpen(false);
    focusButton();
  };
  // A followed link leaves the page (or the app navigates): the next page starts with the menu closed.
  const onClick = (event: MouseEvent) => {
    if ((event.target as Element).closest('a')) setOpen(false);
  };
  // The tour points at the account and at the navigation: on a phone both are behind this button.
  const menu = phoneMenu ? (
    <span key="menu" className={styles.phoneMenu} data-tour={compact ? undefined : 'account'}>
      <button
        ref={buttonRef}
        type="button"
        className={styles.menuButton}
        aria-haspopup={panel ? undefined : 'dialog'}
        aria-expanded={expanded}
        aria-controls={panel ? panelId : undefined}
        aria-label={phoneMenu.name}
        aria-busy={busy || undefined}
        data-tour={compact ? undefined : 'nav'}
        onPointerEnter={prefetch}
        onClick={() => {
          // Safari gives a clicked button no focus: the sheet returns it to what had it.
          focusButton();
          if (open) setOpen(false);
          else if (failed) setOpen(true);
          else openSheet();
        }}
      >
        {compact ? null : <span className={styles.menuLabel}>{phoneMenu.label}</span>}
        {busy ? <span className={styles.spinner} aria-hidden="true" /> : <Icon name="menu" />}
      </button>
      {/* A compact one only once pressed: a visitor's page keeps no empty status of the header. */}
      {!compact || loading ? (
        <span role="status" className={styles.announced}>
          {busy ? phoneMenu.loadingLabel : null}
        </span>
      ) : null}
    </span>
  ) : null;
  // display: contents on a wide header (no box of its own); the collapsible panel on a narrow one.
  const rest = (
    <div key="panel" id={panelId} className={styles.panel} data-open={open} onClick={onClick}>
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
  );
  return (
    // #456: the tour's highlight of a target in the header takes a colour for the stage's (Tour.module.css).
    <header ref={headerRef} className={styles.header} data-tour-surface="stage">
      {/* First focusable element of the page; inside the banner landmark so no content is outside landmarks. */}
      <a href={`#${MAIN_CONTENT_ID}`} className={styles.skipLink}>
        {skipLinkLabel}
      </a>
      {/* Escape closes the open menu from anywhere in it, the button included. */}
      <div
        className={cx(
          styles.inner,
          phoneMenu && styles.collapsible,
          compact && styles.compact,
          (phoneMenu || navItems.length === 0) && styles.bare,
        )}
        onKeyDown={onKeyDown}
      >
        <a ref={brandRef} href={brand.href} className={styles.brand}>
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
        {/* The order of the keyboard is the order on the screen: a compact button comes after what stays. */}
        {compact && !open ? [rest, menu] : [menu, rest]}
      </div>
      {sheet ? (
        <SheetBoundary
          onError={(error) => {
            giveUp(error);
            openPanel();
            focusButton();
          }}
        >
          <Sheet render={sheet} close={close} />
        </SheetBoundary>
      ) : null}
    </header>
  );
}
