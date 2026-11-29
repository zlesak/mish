import type { ReactNode } from 'react';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';
import type { ComponentType } from 'react';
import { useViewer } from './viewer';

/**
 * Models are for signed-in users only (permissions.yaml: anonymous may read nothing). An anonymous visitor gets the
 * page with its h1 and a sign-in notice, and no request goes to the API; the sign-in comes back to this URL. While the
 * session is being restored the page shows a skeleton, so nothing flashes.
 */
export function SignedIn({
  Page,
  title,
  children,
}: {
  Page: ComponentType<RemotePageProps>;
  title: string;
  children: ReactNode;
}) {
  const { t } = useTranslation('models');
  const viewer = useViewer();
  if (viewer.status === 'signed-in') return children;
  return (
    <Page title={title}>
      {viewer.status === 'restoring' ? (
        <Skeleton label={t('common.loading')} rows={3} />
      ) : (
        <Notification
          tone="info"
          title={t('signIn.title')}
          action={<Button onPress={() => void viewer.signIn()}>{t('signIn.button')}</Button>}
        >
          {t('signIn.text')}
        </Notification>
      )}
    </Page>
  );
}
