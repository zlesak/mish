import { useEffect, useState } from 'react';
import { useAuth } from '@mish/auth';
import { useTranslation } from '@mish/i18n';
import { ErrorBoundary } from '../ErrorBoundary';

// Loaded only after the user closed the re-login dialog (not part of any first load, nfr.md).
const loadNotification = () => import('@mish/ui/notification');
const loadButton = () => import('@mish/ui/button');
type Modules = {
  notification: Awaited<ReturnType<typeof loadNotification>>;
  button: Awaited<ReturnType<typeof loadButton>>;
};

/**
 * The user closed the re-login dialog on a protected page (DEVCR-V4 MINOR-3): the page and its form stay, and this
 * notice offers the re-login in a popup again. No redirect, which would drop what the user typed.
 */
export function SessionExpiredNotice() {
  const [modules, setModules] = useState<Modules | null>(null);
  useEffect(() => {
    Promise.all([loadNotification(), loadButton()]).then(
      ([notification, button]) => setModules({ notification, button }),
      (error: unknown) => console.error('session notice failed to load', (error as Error | undefined)?.name),
    );
  }, []);
  if (!modules) return null;
  return (
    <ErrorBoundary name="session notice" fallback={null}>
      <Notice modules={modules} />
    </ErrorBoundary>
  );
}

function Notice({ modules }: { modules: Modules }) {
  const { t } = useTranslation('shell');
  const { reauthenticate } = useAuth();
  const [failed, setFailed] = useState(false);
  const { Notification } = modules.notification;
  const { Button } = modules.button;
  const signInAgain = () => {
    setFailed(false);
    void reauthenticate().then((ok) => setFailed(!ok));
  };
  return (
    <Notification
      tone="warning"
      title={t('session.expiredTitle')}
      action={<Button onPress={signInAgain}>{t('session.signInAgain')}</Button>}
    >
      {failed ? t('session.failed') : t('session.dismissedText')}
    </Notification>
  );
}
