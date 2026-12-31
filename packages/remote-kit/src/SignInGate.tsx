import type { ComponentType, ReactNode } from 'react';
import type { RemotePageProps } from '@mish/mf-config/contract';
import { Button } from '@mish/ui/button';
import { StatePage } from './StatePage';
import { Skeleton } from '@mish/ui/skeleton';
import { useViewer } from './viewer';

/** The remote's own texts: each remote has its catalog namespace. */
export interface SignInTexts {
  loading: string;
  title: string;
  text: string;
  button: string;
  /** The link to the passage of the landing page that says for whom MISH is. */
  about: string;
}

/**
 * A page for signed-in users only. An anonymous visitor gets the page with its h1 and a sign-in notice, and the
 * children are not rendered, so they ask the API nothing; the sign-in comes back to this URL. While the session is
 * being restored the page shows a skeleton, so nothing flashes.
 */
export function SignInGate({
  Page,
  title,
  texts,
  children,
}: {
  Page: ComponentType<RemotePageProps>;
  title: string;
  texts: SignInTexts;
  children: ReactNode;
}) {
  const viewer = useViewer();
  if (viewer.status === 'signed-in') return children;
  if (viewer.status === 'restoring')
    return (
      <Page title={title}>
        <Skeleton label={texts.loading} rows={3} />
      </Page>
    );
  return (
    <StatePage
      Page={Page}
      kind="sign-in"
      title={title}
      text={
        <>
          <strong>{texts.title}</strong>
          {texts.text} <a href="/#for-whom">{texts.about}</a>
        </>
      }
      actions={<Button onPress={() => void viewer.signIn()}>{texts.button}</Button>}
    />
  );
}
