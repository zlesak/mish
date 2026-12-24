import { useTranslation } from '@mish/i18n';
import { LeaveGuardDialog } from '@mish/ui/leave-guard';

export interface EditorLeaveDialogProps {
  isOpen: boolean;
  published: boolean;
  /** A save is on its way: there is no other one to offer. */
  sending: boolean;
  onStay: () => void;
  onLeave: () => void;
  onSave: () => void;
}

/** The leave guard's question in the editor. */
export function EditorLeaveDialog({ isOpen, published, sending, onStay, onLeave, onSave }: EditorLeaveDialogProps) {
  const { t } = useTranslation('chapters');
  return (
    <LeaveGuardDialog
      isOpen={isOpen}
      title={t('editor.leave.title')}
      text={published ? t('editor.leave.textPublished') : t('editor.leave.text')}
      closeLabel={t('editor.leave.close')}
      stayLabel={t('editor.leave.stay')}
      leaveLabel={t('editor.leave.leave')}
      saveLabel={published ? t('editor.leave.savePublished') : t('editor.leave.saveDraft')}
      onStay={onStay}
      {...(sending
        ? {
            title: t('common:save.leave.title'),
            text: t('common:save.leave.text'),
            leaveLabel: t('common:save.leave.leave'),
            saveLabel: undefined,
          }
        : {})}
      onLeave={onLeave}
      onSave={onSave}
    />
  );
}
