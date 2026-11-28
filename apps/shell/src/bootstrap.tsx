import '@mish/ui/global.css';
import './fonts.css';
import { createRoot } from 'react-dom/client';
import { QueryClient } from '@tanstack/react-query';
import { createI18n } from '@mish/i18n';
import { Root } from './Root';
import { preloadActiveRemote } from './remotes';

const root = document.getElementById('root');
if (!root) throw new Error('#root element missing in index.html');

// MF-05: the active route's remote starts loading while the shell initialises i18n.
preloadActiveRemote(window.location.pathname);

// The one i18next instance (@mish/i18n is an MF singleton): shell texts are ready before the first render; a remote's
// namespace loads with its first useTranslation('<remote>').
void createI18n({ namespaces: ['shell'] }).then((i18n) => {
  createRoot(root).render(<Root i18n={i18n} queryClient={new QueryClient()} />);
});
