// The one question of deleting (#1002, NAV-028). What it says of the thing is the caller's; so is the request.
import type { ReactNode } from 'react';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { LazyDialog } from '@mish/ui/notification';

export interface DeleteDialogProps {
  isOpen: boolean;
  /** "Ponechat", the ✕ and Escape. */
  onClose: () => void;
  /** Asks about the named thing: "Smazat kapitolu „X“?". */
  title: string;
  /** "Smazat kapitolu". */
  confirmLabel: string;
  onConfirm: () => void;
  /** The delete is on its way. */
  isPending?: boolean | undefined;
  /** At most five items each, so that they are read on opening. */
  goes: readonly string[];
  stays: readonly string[];
  /** What else the thing has to say: what uses it, why it was not deleted. */
  children?: ReactNode;
}

export function DeleteDialog(props: DeleteDialogProps) {
  const { t } = useTranslation('common');
  return (
    <LazyDialog
      isOpen={props.isOpen}
      onOpenChange={(next) => !next && props.onClose()}
      role="alertdialog"
      title={props.title}
      closeLabel={t('delete.close')}
      actions={() => (
        <>
          <Button variant="secondary" autoFocus onPress={props.onClose}>
            {t('delete.keep')}
          </Button>
          <Button
            variant="danger"
            isPending={!!props.isPending}
            pendingLabel={t('delete.pending')}
            onPress={props.onConfirm}
          >
            {props.confirmLabel}
          </Button>
        </>
      )}
    >
      <p>{t('delete.goes')}</p>
      <ul>
        {props.goes.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <p>{t('delete.stays')}</p>
      <ul>
        {props.stays.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      {props.children}
    </LazyDialog>
  );
}
