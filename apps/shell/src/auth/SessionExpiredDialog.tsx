import { useEffect, useState } from 'react';
import { useAuth } from '@mish/auth';
import { useTranslation } from '@mish/i18n';
import { ErrorBoundary } from '../ErrorBoundary';

// The dialog code (React Aria overlay stack) is not part of the first load (nfr.md): loaded when a session ends.
const loadDialog = () => import('@mish/ui/dialog');
const loadButton = () => import('@mish/ui/button');
type Modules = { dialog: Awaited<ReturnType<typeof loadDialog>>; button: Awaited<ReturnType<typeof loadButton>> };

/**
 * Session ended mid-work (#64): a modal over the page, no navigation, so a half-filled form keeps its content. "Sign
 * in again" opens Keycloak in a popup; requests that hit the end wait and are repeated after it (@mish/auth).
 */
export function SessionExpiredDialog() {
  const { state } = useAuth();
  const [modules, setModules] = useState<Modules | null>(null);
  // A dismissed dialog stays closed; a protected page offers the re-login inline (SessionExpiredNotice).
  const expired = state.status === 'expired' && state.dismissed !== true;
  useEffect(() => {
    if (!expired || modules) return;
    Promise.all([loadDialog(), loadButton()]).then(
      ([dialog, button]) => setModules({ dialog, button }),
      (error: unknown) => console.error('session dialog failed to load', error),
    );
  }, [expired, modules]);
  if (!expired || !modules) return null;
  return (
    <ErrorBoundary name="session dialog" fallback={null}>
      <ExpiredDialog modules={modules} />
    </ErrorBoundary>
  );
}

function ExpiredDialog({ modules }: { modules: Modules }) {
  const { t } = useTranslation('shell');
  const { reauthenticate, dismissReauthentication } = useAuth();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const { Dialog } = modules.dialog;
  const { Button } = modules.button;
  const signInAgain = () => {
    setBusy(true);
    setFailed(false);
    void reauthenticate().then((ok) => {
      setBusy(false);
      setFailed(!ok);
    });
  };
  return (
    <Dialog
      isOpen
      role="alertdialog"
      title={t('session.expiredTitle')}
      closeLabel={t('session.close')}
      onOpenChange={(open) => {
        if (!open) dismissReauthentication();
      }}
      actions={(close) => (
        <>
          <Button variant="secondary" onPress={close}>
            {t('session.later')}
          </Button>
          <Button onPress={signInAgain} isDisabled={busy}>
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
