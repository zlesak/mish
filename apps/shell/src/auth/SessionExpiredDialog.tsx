import { useState } from 'react';
import { useAuth } from '@mish/auth';
import { useTranslation } from '@mish/i18n';
import { ErrorBoundary } from '../ErrorBoundary';
import { PlainSessionDialog } from './PlainSessionExpired';
import { useSessionParts } from './useSessionParts';

// The dialog code (React Aria overlay stack) is not part of the first load (nfr.md): loaded when a session ends.
const loadParts = () =>
  Promise.all([import('@mish/ui/dialog'), import('@mish/ui/button')]).then(([dialog, button]) => ({ dialog, button }));
type Parts = Awaited<ReturnType<typeof loadParts>>;

/**
 * Session ended mid-work (#64): a modal over the page, no navigation, so a half-filled form keeps its content. "Sign
 * in again" opens Keycloak in a popup; requests that hit the end wait and are repeated after it (@mish/auth).
 */
export function SessionExpiredDialog() {
  const { state } = useAuth();
  // A dismissed dialog stays closed; a protected page offers the re-login inline (SessionExpiredNotice).
  const expired = state.status === 'expired' && state.dismissed !== true;
  const { parts, missing } = useSessionParts(expired, loadParts, 'session dialog');
  if (!expired || (!parts && !missing)) return null;
  return <Expired parts={parts} />;
}

/** The dialog, or the plain one if its code was missing on opening. */
function Expired({ parts }: { parts: Parts | null }) {
  // What was shown stays until it is closed: a swap would lose what the focus returns to.
  const [shown] = useState(parts);
  const { reauthenticate, dismissReauthentication } = useAuth();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const signInAgain = () => {
    setBusy(true);
    setFailed(false);
    void reauthenticate().then((ok) => {
      setBusy(false);
      setFailed(!ok);
    });
  };
  const props = { busy, failed, onSignIn: signInAgain, onClose: dismissReauthentication };
  const plain = <PlainSessionDialog {...props} />;
  if (!shown) return plain;
  return (
    <ErrorBoundary name="session dialog" fallback={plain}>
      <ExpiredDialog parts={shown} {...props} />
    </ErrorBoundary>
  );
}

function ExpiredDialog({
  parts,
  busy,
  failed,
  onSignIn,
  onClose,
}: {
  parts: Parts;
  busy: boolean;
  failed: boolean;
  onSignIn: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('shell');
  const { Dialog } = parts.dialog;
  const { Button } = parts.button;
  return (
    <Dialog
      isOpen
      role="alertdialog"
      title={t('session.expiredTitle')}
      closeLabel={t('session.close')}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      actions={(close) => (
        <>
          <Button variant="secondary" onPress={close}>
            {t('session.later')}
          </Button>
          <Button onPress={onSignIn} isDisabled={busy}>
            {t('session.signInAgain')}
          </Button>
        </>
      )}
    >
      <p>{t('session.expiredText')}</p>
      {failed ? <p role="alert">{t('session.failed')}</p> : null}
    </Dialog>
  );
}
