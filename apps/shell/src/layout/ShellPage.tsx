import { AppFooter } from '@mish/ui/app-footer';
import { AppHeader } from '@mish/ui/app-header';
import { Page } from '@mish/ui/page';
import { useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';
import { useLocation } from 'react-router';
import { remoteList, remotes } from '../remotes';
import { AccountMenu } from './AccountMenu';
import { useFocusAfterNavigation } from './navigationFocus';

function Header() {
  const { t } = useTranslation('shell');
  const { pathname } = useLocation();
  const current = (basePath: string) => pathname === basePath || pathname.startsWith(`${basePath}/`);
  const label = { chapters: t('nav.chapters'), models: t('nav.models') };
  const order = ['chapters', 'models'] as const satisfies readonly (typeof remoteList)[number][];
  return (
    <AppHeader
      brand={{ label: t('app.name'), href: '/' }}
      navigationLabel={t('nav.label')}
      skipLinkLabel={t('skipLink')}
      navItems={order.map((name) => ({
        id: name,
        label: label[name],
        href: remotes[name].basePath,
        isCurrent: current(remotes[name].basePath),
      }))}
      actions={<AccountMenu />}
    />
  );
}

function Footer() {
  const { t } = useTranslation('shell');
  return (
    <AppFooter
      navigationLabel={t('footer.label')}
      operator={t('footer.operator')}
      contact={{ label: t('info.contact'), href: '/informace#kontakt' }}
      links={{
        accessibility: { label: t('info.accessibility'), href: '/informace#pristupnost' },
        privacy: { label: t('info.privacy'), href: '/informace#osobni-udaje' },
        cookies: { label: t('info.cookies'), href: '/informace#cookies' },
        licences: { label: t('info.licences'), href: '/informace#licence' },
      }}
    />
  );
}

/**
 * Page template of the whole application (@mish/ui Page with the shell's header and footer): landmarks, skip link
 * target, one h1, document title "<title> – MISH". The shell's own pages use it and every remote gets it in its props
 * (MF-03), so a remote never renders a header, footer or a second h1.
 */
export function ShellPage({
  title,
  actions,
  children,
  placeholder = false,
}: RemotePageProps & {
  /** Loading state of a remote: does not take the focus a navigation requested (the remote's page will). */
  placeholder?: boolean;
}) {
  const { t } = useTranslation('shell');
  useFocusAfterNavigation(!placeholder);
  return (
    <Page title={title} siteName={t('app.name')} header={<Header />} footer={<Footer />} headerActions={actions}>
      {children}
    </Page>
  );
}
