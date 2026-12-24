import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '@mish/i18n';
import actions from '../layout/actions.module.css';
import styles from './PlainSessionExpired.module.css';
import type { Failure } from './useReauthentication';

/** Says that signing in is under way: there from the start, so that a screen reader is told when it fills. */
export function SigningInStatus({ busy }: { busy: boolean }) {
  const { t } = useTranslation('shell');
  return (
    <span role="status" className={styles.status}>
      {busy ? t('session.signingIn') : ''}
    </span>
  );
}

interface DialogProps {
  busy: boolean;
  failed: Failure;
  onSignIn: () => void;
  onClose: () => void;
}

/**
 * Stands for the re-login dialog whose code did not arrive (#713): a native modal dialog, which needs no file of its
 * own.
 */
export function PlainSessionDialog({ busy, failed, onSignIn, onClose }: DialogProps) {
  const { t } = useTranslation('shell');
  const titleId = useId();
  const textId = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const openerRef = useRef<Element | null>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      openerRef.current = document.activeElement;
      dialog.showModal();
      // Itself, not its first button: a small screen then opens at the title.
      dialog.focus();
    }
    // Once the dialog is gone, not before: what is behind a modal dialog takes no focus.
    return () => (openerRef.current as HTMLElement | null)?.focus();
  }, []);
  // In <body> and marked as React Aria's top layer: an open dialog of the page neither makes it inert nor takes the focus.
  return createPortal(
    <dialog
      ref={ref}
      className={styles.dialog}
      role="alertdialog"
      aria-labelledby={titleId}
      aria-describedby={textId}
      data-react-aria-top-layer="true"
      data-mish-dialog=""
      tabIndex={-1}
      // The browser may close a modal dialog by itself.
      onClose={onClose}
      // Here, not left to the browser: a listener of the page (the guided tour's) would cancel that and act itself.
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <h2 id={titleId}>{t('session.expiredTitle')}</h2>
      <p id={textId}>{t('session.expiredText')}</p>
      {failed ? <p role="alert">{failed === 'unavailable' ? t('session.unavailable') : t('session.failed')}</p> : null}
      <SigningInStatus busy={busy} />
      <div className={actions.row}>
        <button type="button" className={`${actions.button} ${actions.secondary}`} onClick={onClose}>
          {t('session.later')}
        </button>
        {/* Pressable while signing in: the press brings the window to the front. */}
        <button type="button" className={`${actions.button} ${actions.primary}`} onClick={onSignIn}>
          {busy ? t('session.signingIn') : t('session.signInAgain')}
        </button>
      </div>
    </dialog>,
    document.body,
  );
}

/** The same for the notice on a protected page. */
export function PlainSessionNotice({ busy, failed, onSignIn }: Omit<DialogProps, 'onClose'>) {
  const { t } = useTranslation('shell');
  // The status is beside the alert, and the button's new name is kept out of it: told once.
  return (
    <>
      <SigningInStatus busy={busy} />
      <div className={styles.notice} role="alert">
        <h2>{t('session.expiredTitle')}</h2>
        <p>
          {failed === 'unavailable'
            ? t('session.unavailable')
            : failed
              ? t('session.failed')
              : t('session.dismissedText')}
        </p>
        <button type="button" aria-live="off" className={`${actions.button} ${actions.primary}`} onClick={onSignIn}>
          {busy ? t('session.signingIn') : t('session.signInAgain')}
        </button>
      </div>
    </>
  );
}
