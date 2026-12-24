import { useState } from 'react';
import { useAuth } from '@mish/auth';
import { useTranslation } from '@mish/i18n';
import { ErrorBoundary } from '../ErrorBoundary';
import { PlainSessionNotice } from './PlainSessionExpired';
import { useSessionParts } from './useSessionParts';

// Loaded only after the user closed the re-login dialog (not part of any first load, nfr.md).
const loadParts = () =>
  Promise.all([import('@mish/ui/notification'), import('@mish/ui/button')]).then(([notification, button]) => ({
    notification,
    button,
  }));
type Parts = Awaited<ReturnType<typeof loadParts>>;

/**
 * The user closed the re-login dialog on a protected page (DEVCR-V4 MINOR-3): the page and its form stay, and this
 * notice offers the re-login in a popup again. No redirect, which would drop what the user typed.
 */
export function SessionExpiredNotice() {
  const { parts, missing } = useSessionParts(true, loadParts, 'session notice');
  const { reauthenticate } = useAuth();
  const [failed, setFailed] = useState(false);
  const signInAgain = () => {
    setFailed(false);
    void reauthenticate().then((ok) => setFailed(!ok));
  };
  const plain = <PlainSessionNotice failed={failed} onSignIn={signInAgain} />;
  if (!parts) return missing ? plain : null;
  return (
    <ErrorBoundary name="session notice" fallback={plain}>
      <Notice parts={parts} failed={failed} onSignIn={signInAgain} />
    </ErrorBoundary>
  );
}

function Notice({ parts, failed, onSignIn }: { parts: Parts; failed: boolean; onSignIn: () => void }) {
  const { t } = useTranslation('shell');
  const { Notification } = parts.notification;
  const { Button } = parts.button;
  return (
    <Notification
      tone="warning"
      title={t('session.expiredTitle')}
      action={<Button onPress={onSignIn}>{t('session.signInAgain')}</Button>}
    >
      {failed ? t('session.failed') : t('session.dismissedText')}
    </Notification>
  );
}
