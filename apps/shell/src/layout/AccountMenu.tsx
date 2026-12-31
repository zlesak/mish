import { CircleUserRound } from 'lucide-react';
import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useAuth } from '@mish/auth';
import { useTranslation } from '@mish/i18n';
import type { MenuButtonProps } from '@mish/ui/menu';
import { showToast } from '@mish/ui/toast';
import { RETURN_PARAM } from '../auth/config';
import { paths } from '../paths';
import { ErrorBoundary } from '../ErrorBoundary';
import { accountItems, runAccountAction } from './accountItems';
import styles from './AccountMenu.module.css';

// nfr.md (shared JS per route): MenuButton pulls React Aria's popover/overlay stack (~38 kB gzip), so the header renders
// a plain button and loads @mish/ui/menu only when the user opens the menu (or points at / focuses the trigger).
const loadMenu = () => import('@mish/ui/menu');
type MenuModule = Awaited<ReturnType<typeof loadMenu>>;

/** Renders the loaded MenuButton (the module comes in props, so no component is created during render). */
function LoadedMenu({ module, ...props }: MenuButtonProps & { module: MenuModule }) {
  const { MenuButton } = module;
  return <MenuButton {...props} />;
}

/**
 * Account menu in the header: a "Přihlásit" link (back to this page, #246) for a visitor; the profile (#62) and
 * sign-out menu for a signed-in user (@mish/auth).
 * The menu code is loaded by hand, not with React.lazy: a failed load (a tab still open after a release switch asks
 * for a chunk that is gone, or a flaky network) must not throw during render. It shows a toast from the catalog that
 * asks for a reload (Module Federation caches the failed shared-module load) and keeps the stand-in trigger. A render
 * error of the loaded menu falls back to the trigger.
 */
export function AccountMenu() {
  const { t } = useTranslation('shell');
  const [menuModule, setMenuModule] = useState<MenuModule | null>(null);
  const [loading, setLoading] = useState(false);
  const { user, state } = useAuth();
  // #234: the silent restore (~0.2-0.5 s after a page load) decides between sign-in and the user's menu, so the trigger
  // waits for it: a menu opened before would be rebuilt under the user's hands.
  const restoring = state.status === 'restoring';
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  const label = user ? t('account.signedInAs', { name: user.name }) : t('account.menu');
  const signInHref = `${paths.signIn}?${new URLSearchParams({ [RETURN_PARAM]: `${pathname}${search}${hash}` })}`;
  const items = user ? accountItems(t) : [];
  const open = () => {
    if (loading || restoring) return;
    setLoading(true);
    loadMenu().then(
      (module) => {
        setMenuModule(module);
        setLoading(false);
      },
      (error: unknown) => {
        console.error('account menu failed to load', error);
        showToast({ tone: 'danger', title: t('account.menuFailed') });
        setLoading(false);
      },
    );
  };
  const prefetch = () => {
    // eslint-disable-next-line mish/no-dropped-rejection -- only fetched ahead; opening the menu loads it again and says a failure
    loadMenu().catch(() => undefined);
  };
  // #655: below the widest header a user's button is an icon; the name stays its accessible name.
  const content = user ? (
    <>
      <CircleUserRound className={styles.icon} strokeWidth={1.75} aria-hidden="true" focusable="false" />
      <span className={styles.name}>{label}</span>
    </>
  ) : (
    label
  );
  const trigger = (
    <button
      type="button"
      className={styles.trigger}
      aria-haspopup="menu"
      aria-expanded={false}
      disabled={restoring}
      aria-busy={restoring || undefined}
      data-phone-keep={user ? undefined : ''}
      onClick={open}
      onPointerEnter={prefetch}
      onFocus={prefetch}
    >
      {content}
      <span className={styles.chevron} aria-hidden="true" />
    </button>
  );
  // #246: a visitor gets a plain "Přihlásit" link (sign-in with the way back to this page), not a menu of one item.
  // While the silent restore runs the stand-in trigger stays (disabled, aria-busy) so the header does not flip twice.
  if (!user && !restoring) {
    return (
      <a className={styles.trigger} href={signInHref} data-phone-keep="">
        {t('account.signIn')}
      </a>
    );
  }
  // #456: the tour's "Nabídka účtu" step points here, and its focus falls back here when its opener is gone.
  const account = {
    className: user ? `${styles.tourTarget} ${styles.account}` : styles.tourTarget,
    title: user ? label : undefined,
  };
  if (!menuModule)
    return (
      <span {...account} data-tour="account" data-phone-keep={user ? undefined : ''}>
        {trigger}
      </span>
    );
  return (
    <span {...account} data-tour="account">
      <ErrorBoundary name="account menu" fallback={trigger}>
        <LoadedMenu
          module={menuModule}
          items={items}
          onAction={(id) => runAccountAction(String(id), t)}
          onNavigate={(href) => void navigate(href)}
          onNavy
          openOnMount
        >
          {content}
        </LoadedMenu>
      </ErrorBoundary>
    </span>
  );
}
