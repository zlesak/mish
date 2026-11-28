import '@mish/ui/global.css';
import './fonts.css';
import { createRoot } from 'react-dom/client';
import { QueryClient } from '@tanstack/react-query';
import { configureAuth, isSigninCallback, startAuth } from '@mish/auth';
import { createI18n } from '@mish/i18n';
import { authSettings } from './auth/config';
import { Root } from './Root';
import { preloadActiveRemote } from './remotes';

const root = document.getElementById('root');
if (!root) throw new Error('#root element missing in index.html');

// MF-05: the active route's remote starts loading while the shell initialises i18n.
preloadActiveRemote(window.location.pathname);

// Sign-in (R16): one session for the page. Keycloak's redirect back is finished before the router reads the URL (it
// leaves for returnTo); otherwise the session is restored in the background (hidden frame) while the page renders,
// and protected routes wait for it (RequireRole).
configureAuth(authSettings(window.location.origin));
const callback = isSigninCallback(new URL(window.location.href));
const auth = startAuth();
auth.catch((error: unknown) => console.warn('sign-in start-up failed', error));

// The one i18next instance (@mish/i18n is an MF singleton): shell texts are ready before the first render; a remote's
// namespace loads with its first useTranslation('<remote>').
void Promise.all([createI18n({ namespaces: ['shell'] }), callback ? auth : undefined]).then(([i18n]) => {
  createRoot(root).render(<Root i18n={i18n} queryClient={new QueryClient()} />);
});
