import { useTranslation } from '@mish/i18n';
import { ErrorBoundary } from '../ErrorBoundary';
import { PlainSessionNotice, SigningInStatus } from './PlainSessionExpired';
import { useReauthentication, type Failure } from './useReauthentication';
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
  const { busy, failed, signInAgain } = useReauthentication();
  const plain = <PlainSessionNotice busy={busy} failed={failed} onSignIn={signInAgain} />;
  if (!parts) return missing ? plain : null;
  return (
    <ErrorBoundary name="session notice" fallback={plain}>
      <Notice parts={parts} busy={busy} failed={failed} onSignIn={signInAgain} />
    </ErrorBoundary>
  );
}

function Notice({
  parts,
  busy,
  failed,
  onSignIn,
}: {
  parts: Parts;
  busy: boolean;
  failed: Failure;
  onSignIn: () => void;
}) {
  const { t } = useTranslation('shell');
  const { Notification } = parts.notification;
  const { Button } = parts.button;
  // The status is beside the alert, and the button's new name is kept out of it: told once.
  return (
    <>
      <SigningInStatus busy={busy} />
      <Notification
        tone="warning"
        title={t('session.expiredTitle')}
        action={
          <span aria-live="off">
            <Button onPress={onSignIn}>{busy ? t('session.signingIn') : t('session.signInAgain')}</Button>
          </span>
        }
      >
        {failed === 'unavailable'
          ? t('session.unavailable')
          : failed
            ? t('session.failed')
            : t('session.dismissedText')}
      </Notification>
    </>
  );
}
