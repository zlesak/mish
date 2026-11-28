// A typical listing route (#66 states, header, footer, pagination): the measurement page for the singleton budget.
import { AppFooter } from '@mish/ui/app-footer';
import { AppHeader } from '@mish/ui/app-header';
import { Button } from '@mish/ui/button';
import { EmptyState } from '@mish/ui/empty-state';
import { Notification } from '@mish/ui/notification';
import { Page } from '@mish/ui/page';
import { Pagination } from '@mish/ui/pagination';
import { Skeleton } from '@mish/ui/skeleton';
import { StatusBadge } from '@mish/ui/status-badge';
import { TextField } from '@mish/ui/text-field';
import { showToast } from '@mish/ui/toast';
import { lazy } from 'react';
import { texts } from '../texts';

// Loaded only where rendered, so the plain listing route never downloads the menu (popover/overlay) code.
const UserMenu = lazy(() => import('./UserMenu'));

const t = texts.list;

export default function ListingPage({ withUserMenu = true }: { withUserMenu?: boolean }) {
  return (
    <Page
      title={t.title}
      siteName={t.siteName}
      header={
        <AppHeader
          brand={{ label: t.brand, href: '/' }}
          navigationLabel={t.nav}
          skipLinkLabel={t.skip}
          navItems={[{ id: 'models', label: t.models, href: '/?page=listing', isCurrent: true }]}
          actions={withUserMenu ? <UserMenu /> : undefined}
        />
      }
      footer={
        <AppFooter
          navigationLabel={t.footerNav}
          operator={t.operator}
          contact={{ label: t.contact, href: 'mailto:kontakt@example.invalid' }}
          links={{
            accessibility: { label: t.accessibility, href: '/a' },
            privacy: { label: t.privacy, href: '/p' },
            cookies: { label: t.cookies, href: '/c' },
            licences: { label: t.licences, href: '/l' },
          }}
        />
      }
      headerActions={<Button onPress={() => showToast({ tone: 'success', title: texts.toast })}>{texts.button}</Button>}
    >
      <TextField label={t.search} type="search" />
      <Notification tone="info" title={t.info} />
      <Skeleton label={t.loading} rows={1} />
      <StatusBadge tone="success" label={t.status} />
      <EmptyState kind="no-match" title={t.empty} />
      <Pagination
        page={1}
        pageCount={5}
        labels={{ navigation: t.pagination, previous: t.previous, next: t.next, page: (p) => `${t.page} ${p}` }}
      />
    </Page>
  );
}
