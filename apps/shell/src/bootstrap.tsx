import '@mish/ui/global.css';
import './fonts.css';
import { createRoot } from 'react-dom/client';
import { configureAuth, isSigninCallback, startAuth } from '@mish/auth';
import { initWebFlags } from '@mish/flags/web';
import { createI18n, type I18n } from '@mish/i18n';
import { watchHistorySteps } from '@mish/ui/page';
import { authSettings } from './auth/config';
import { renderKeepingPlace } from './landing/keepPlace';
import { loadLanding } from './landing/load';
import { watchOutsideLinks } from './links/outsideLinks';
import { startShellRum } from './observability/rum';
import { paths } from './paths';
import { watchPlace } from './layout/place';
import { signInLanguage, storedLanguage } from './prefs/language';
import { Root } from './Root';
import { createQueryClient } from './queryClient';
import { preloadActiveRemote } from './remotes';
import { pageTexts } from './texts';

const root = document.getElementById('root');
if (!root) throw new Error('#root element missing in index.html');

// Before the router mounts: a form's leave guard is asked about Back and Forward ahead of it.
watchHistorySteps();
// #772: the place on the page over a reload.
watchPlace();
// NAV-031: a link out of MISH asks first.
watchOutsideLinks();

// MF-05: the active route's remote starts loading while the shell initialises i18n.
preloadActiveRemote(window.location.pathname);
// The same for the information page, a part of its own (App.tsx).
if (window.location.pathname === paths.info)
  import('./info/InfoPage').catch((error: unknown) => console.warn('preload of the information page failed', error));

// Sign-in (R16): one session for the page. Keycloak's redirect back is finished before the router reads the URL (it
// leaves for returnTo); otherwise the session is restored in the background (hidden frame) while the page renders,
// and protected routes wait for it (RequireRole).
let reloadText: ((signedOut: boolean) => string) | undefined;
let signOutText: (() => string) | undefined;
let texts: I18n | undefined;
configureAuth({
  ...authSettings(window.location.origin),
  reloadText: (signedOut) => reloadText?.(signedOut) ?? 'MISH',
  signOutText: () => signOutText?.() ?? 'MISH',
  language: () => signInLanguage(texts),
});
const callback = isSigninCallback(new URL(window.location.href));
const auth = startAuth();
auth.catch((error: unknown) => console.warn('sign-in start-up failed', error));

// Feature flags (D4, R22), not awaited: until /api/flags answers (3 s at most), useFlag returns the typed defaults and
// re-renders. RUM (FE-07, R23) starts after the first render (below), so release.json never delays the active remote
// (MF-05); web-vitals reads buffered entries, and RUM checks the `rum` flag before every send.
void initWebFlags();

// The one i18next instance (@mish/i18n is an MF singleton): shell texts are ready before the first render, and beside
// them those of the page opened (#818: the pre-rendered landing page stays until then); a remote's namespace loads with
// its first useTranslation('<remote>').
const namespaces = ['shell', ...pageTexts(window.location.pathname)];
// The landing page's own file, asked for at the same moment (landing/load.tsx); one that does not come is asked for
// again by the page, which says so.
const landing =
  window.location.pathname === paths.landing
    ? loadLanding().catch((error: unknown) => console.warn('preload of the landing page failed', error))
    : undefined;
void Promise.all([createI18n({ language: storedLanguage(), namespaces }), callback ? auth : undefined, landing]).then(
  ([i18n]) => {
    texts = i18n;
    reloadText = (signedOut) =>
      signedOut ? i18n.t('session.signedOutReload', { ns: 'shell' }) : i18n.t('session.reload', { ns: 'shell' });
    signOutText = () => i18n.t('session.finishSignOut', { ns: 'shell' });
    // #911: the keyboard stays where it was on the pre-rendered landing page.
    renderKeepingPlace(root, () => createRoot(root).render(<Root i18n={i18n} queryClient={createQueryClient()} />));
    void startShellRum();
  },
);
