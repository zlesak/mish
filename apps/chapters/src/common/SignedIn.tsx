import type { ComponentType, ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import type { RemotePageProps } from '@mish/mf-config/contract';
import { SignInGate } from '@mish/remote-kit/sign-in-gate';

/** Chapters are for signed-in users only (permissions.yaml: anonymous may read nothing). */
export function SignedIn({
  Page,
  title,
  children,
}: {
  Page: ComponentType<RemotePageProps>;
  title: string;
  children: ReactNode;
}) {
  const { t } = useTranslation('chapters');
  return (
    <SignInGate
      Page={Page}
      title={title}
      texts={{
        loading: t('common.loading'),
        title: t('signIn.title'),
        text: t('signIn.text'),
        button: t('signIn.button'),
        about: t('signIn.about'),
      }}
    >
      {children}
    </SignInGate>
  );
}
