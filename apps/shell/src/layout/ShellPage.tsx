import { AppFooter } from '@mish/ui/app-footer';
import { AppHeader } from '@mish/ui/app-header';
import { Page } from '@mish/ui/page';
import { useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';
import type { ReactNode } from 'react';
import { useLocation } from 'react-router';
import { useAuth } from '@mish/auth';
import { useRumRoute } from '../observability/route-template';
import { infoHref, paths } from '../paths';
import { groupsPath, remoteForPath, remoteList, remotes } from '../remotes';
import { AccountMenu } from './AccountMenu';
import styles from './actions.module.css';
import './footerBelow.css';
import { DocsLink } from './DocsLink';
import { LanguageSwitch } from './LanguageSwitch';
import { useFocusAfterNavigation } from './navigationFocus';
import type { ModuleItem } from './PhoneMenu';
import { ScrollToTop, scrollToTop } from './ScrollToTop';
import { ThemeToggle } from './ThemeToggle';

/** The MISH icon before the word mark (#254): a 64 px file for a 32 px box (sharp on 2x screens), size reserved. */
const BRAND_LOGO = { src: '/icons/mish-logo-64.png', width: 32, height: 32 } as const;

/** #655: the phone menu's sheet and the dialog it is made of are loaded when the menu is first asked for. */
const loadPhoneMenu = () => import('./PhoneMenu');

function Header() {
  const { t } = useTranslation('shell');
  const { pathname } = useLocation();
  const { user } = useAuth();
  const current = (basePath: string) => pathname === basePath || pathname.startsWith(`${basePath}/`);
  const managesGroups = user?.roles.some((role) => role === 'teacher' || role === 'admin') ?? false;
  const label = {
    chapters: t('nav.chapters'),
    courses: t('nav.courses'),
    models: t('nav.models'),
    quizzes: t('nav.quizzes'),
  };
  // #457: the order in which a teacher builds content, the same for every role: models, the chapters that show them,
  // the quizzes, and last the courses that put it all together (and hold the groups they are granted to). Replaces
  // #381's courses-after-chapters.
  const order = ['models', 'chapters', 'quizzes', 'courses'] as const satisfies readonly (typeof remoteList)[number][];
  // #246: models, chapters, quizzes and courses are for signed-in users, so only they get the main navigation (R54:
  // "Přehled" first). A visitor (and the header during the silent restore, ~0.3 s) has the word mark, the
  // documentation, the theme and "Přihlásit"; the navigation appears after the restore without moving anything (the
  // actions are right-aligned, the header height is fixed by the word mark).
  const navItems: ModuleItem[] = user
    ? [
        {
          id: 'dashboard' as const,
          label: t('nav.dashboard'),
          href: paths.dashboard,
          isCurrent: pathname === paths.dashboard,
        },
        ...order.map((name) => ({
          id: name,
          label: label[name],
          href: remotes[name].basePath,
          // The group pages lie under the courses' address but have an item of their own (NAV-032).
          isCurrent: current(remotes[name].basePath) && !current(groupsPath),
        })),
      ]
    : [];
  // #1060: who manages groups has them before Kurzy (a course is granted to a group); a student joins with a code.
  if (managesGroups)
    navItems.splice(-1, 0, {
      id: 'groups',
      label: t('nav.groups'),
      href: groupsPath,
      isCurrent: current(groupsPath),
    });
  const currentModule = navItems.find((item) => item.isCurrent)?.label;
  return (
    <AppHeader
      // #246: the word mark always leads to the home page; the overview is the "Přehled" item.
      brand={{ label: t('app.name'), href: paths.landing, logo: BRAND_LOGO }}
      navigationLabel={t('nav.label')}
      skipLinkLabel={t('skipLink')}
      navItems={navItems}
      actions={
        <>
          {/* First: it comes and goes with who is here, and nothing moves (the actions are right-aligned). */}
          <LanguageSwitch />
          <DocsLink />
          <ThemeToggle />
          <AccountMenu />
        </>
      }
      phoneMenu={{
        // NAV-020: a visitor's button is the icon alone; "Přihlásit se" stays beside it in the row.
        ...(user
          ? {
              label: currentModule ?? t('nav.menu'),
              name: currentModule ? t('nav.menuLabelAt', { current: currentModule }) : t('nav.menuLabel'),
            }
          : { name: t('nav.menu') }),
        loadingLabel: t('common:lazyLoading'),
        load: () => loadPhoneMenu().then(({ PhoneMenu }) => (close) => <PhoneMenu items={navItems} close={close} />),
      }}
    />
  );
}

function Footer() {
  const { t } = useTranslation('shell');
  return (
    <AppFooter
      navigationLabel={t('footer.label')}
      operator={t('footer.operator')}
      contact={{ label: t('info.contact'), href: infoHref('contact') }}
      toTop={{ label: t('scrollTop'), onClick: scrollToTop }}
      links={{
        accessibility: { label: t('info.accessibility'), href: infoHref('accessibility') },
        privacy: { label: t('info.privacy'), href: infoHref('privacy') },
        cookies: { label: t('info.cookies'), href: infoHref('cookies') },
        licences: { label: t('info.licences'), href: infoHref('licences') },
      }}
    />
  );
}

/**
 * Page template of the whole application (@mish/ui Page with the shell's header and footer): landmarks, skip link
 * target, one h1, document title "MISH – <title>". The shell's own pages use it and every remote gets it in its props
 * (MF-03), so a remote never renders a header, footer or a second h1.
 */
export function ShellPage({
  title,
  actions,
  children,
  notice,
  placeholder = false,
  atMountPoint = false,
  centered = false,
  scene = false,
  saysSignInOutage = false,
  titleHidden = false,
  sceneContent,
}: Omit<RemotePageProps, 'children'> & {
  children?: ReactNode;
  /** The h1 is read, not shown (a page that is on its way). */
  titleHidden?: boolean;
  /** The page is about signing in not working itself. */
  saysSignInOutage?: boolean;
  /** Before the h1: the overview's offer of the guided tour (#474), above what the cookie bar covers on a phone. */
  notice?: ReactNode;
  /** Centred h1, for the landing page. */
  centered?: boolean;
  /** Shown at a remote's mount point instead of the remote (it failed to load): RUM gets the mount point. */
  atMountPoint?: boolean;
  /** Loading state of a remote: does not take the focus a navigation requested (the remote's page will). */
  placeholder?: boolean;
}) {
  const { t } = useTranslation('shell');
  const { state } = useAuth();
  // Only a visitor the start-up could not ask about: one who is signed out reads nothing of it.
  const outage = !saysSignInOutage && state.status === 'anonymous' && state.unavailable === true;
  // A press on "Přihlásit se" asks the service before the page leaves: this stands in for the note meanwhile.
  const signingIn = state.status === 'anonymous' && state.signingIn === true;
  useFocusAfterNavigation(!placeholder);
  // RUM (FE-07): the template of the route this page is shown on; a loading placeholder only its mount point.
  useRumRoute(remoteForPath(useLocation().pathname) ?? 'shell', placeholder, atMountPoint);
  return (
    <Page
      title={title}
      siteName={t('app.name')}
      header={<Header />}
      footer={<Footer />}
      headerActions={actions}
      notice={
        outage || signingIn ? (
          <>
            <p className={styles.hint} role="status">
              {signingIn ? t('signIn.redirecting') : t('signIn.unavailableNote')}
            </p>
            {notice}
          </>
        ) : (
          notice
        )
      }
      centered={centered}
      scene={scene}
      {...(sceneContent ? { sceneContent } : {})}
      titleHidden={titleHidden}
    >
      {children}
      {/* Over a page from edge to edge the button would cover content; the footer's link leads up there. */}
      {sceneContent ? null : <ScrollToTop />}
    </Page>
  );
}
