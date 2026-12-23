import { useSyncExternalStore } from 'react';
import { useTranslation } from '@mish/i18n';
import type { LeaveGuardDialogProps } from '@mish/ui/leave-guard';
import { questionText, signOutState, type Question } from './signOut';
import styles from './SignOutDialog.module.css';

/** Renders the loaded dialog (the module comes in props, so no component is created during render). */
function LoadedDialog({ module, ...props }: LeaveGuardDialogProps & { module: Question['module'] }) {
  const { LeaveGuardDialog } = module;
  return <LeaveGuardDialog {...props} />;
}

/**
 * "Odhlásit se?" (NAV-006) with "Zůstat", in the leave guard's dialog, and the status of a sign-out that takes long. The
 * status region is always there: a live region that appears with its text is not read out.
 */
export function SignOutDialog() {
  const { t } = useTranslation('shell');
  const question = useSyncExternalStore(signOutState.subscribe, signOutState.question);
  const slow = useSyncExternalStore(signOutState.subscribe, signOutState.slow);
  return (
    <>
      <div role="status" className={slow ? styles.running : styles.unseen}>
        {slow ? t('account.signingOut') : null}
      </div>
      {question ? (
        <LoadedDialog
          module={question.module}
          isOpen
          title={t('account.signOutAsk.title')}
          text={questionText(t, question.loses)}
          closeLabel={t('session.close')}
          stayLabel={t('account.signOutAsk.stay')}
          leaveLabel={t('account.signOut')}
          onStay={() => signOutState.answer(false)}
          onLeave={() => signOutState.answer(true)}
        />
      ) : null}
    </>
  );
}
