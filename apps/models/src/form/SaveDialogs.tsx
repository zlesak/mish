// The questions of the form's save: publish despite warnings, leave with unsaved work, and a model someone else changed.
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import type { useLeaveGuard } from '@mish/ui/leave-guard';
import { LazyDialog } from '@mish/ui/notification';
import type { FormFinding } from './files';
import { findingText } from './findingText';

export function WarningsDialog({
  open,
  warnings,
  editing,
  published,
  onClose,
  onSaveDraft,
  onPublish,
}: {
  open: boolean;
  warnings: readonly FormFinding[];
  editing: boolean;
  published: boolean;
  onClose: () => void;
  onSaveDraft: () => void;
  onPublish: () => void;
}) {
  const { t } = useTranslation('models');
  return (
    <LazyDialog
      isOpen={open}
      onOpenChange={(next) => !next && onClose()}
      role="alertdialog"
      title={t('form.warningsDialog.title')}
      closeLabel={t('common.close')}
      actions={(close) => (
        <>
          <Button variant="secondary" onPress={close}>
            {t('form.warningsDialog.back')}
          </Button>
          <Button variant="quiet" onPress={onSaveDraft}>
            {editing ? t('form.save') : t('form.saveDraft')}
          </Button>
          <Button onPress={onPublish}>{t('form.warningsDialog.publish')}</Button>
        </>
      )}
    >
      <p>{t('form.warningsDialog.text', { count: warnings.length })}</p>
      <ul>
        {warnings.map((w) => (
          <li key={`${w.code}-${w.fileKey ?? ''}-${JSON.stringify(w.params ?? {})}`}>{findingText(t, w)}</li>
        ))}
      </ul>
      <p>{t('form.warningsDialog.later')}</p>
      {published ? null : <p>{t('whoSees')}</p>}
    </LazyDialog>
  );
}

export function LeaveDialog({
  guard,
  sending,
  pending,
}: {
  guard: ReturnType<typeof useLeaveGuard>;
  /** A save is on its way. */
  sending: boolean;
  /** Files still uploaded or checked. */
  pending: number;
}) {
  const { t } = useTranslation('models');
  const leaveQuestion = sending
    ? {
        title: t('common:save.leave.title'),
        text: t('common:save.leave.text'),
        leaveLabel: t('common:save.leave.leave'),
      }
    : {
        title: t('form.leave.title'),
        text: pending > 0 ? t('form.leave.uploading', { count: pending }) : t('form.leave.text'),
        leaveLabel: t('form.leave.leave'),
      };

  return (
    <LazyDialog
      question={{
        ...leaveQuestion,
        stayLabel: t('form.leave.stay'),
        onLeave: guard.leave,
      }}
      isOpen={guard.pending !== null}
      onOpenChange={(open) => !open && guard.stay()}
      role="alertdialog"
      title={leaveQuestion.title}
      closeLabel={t('common.close')}
      actions={() => (
        <>
          <Button variant="secondary" onPress={guard.leave}>
            {leaveQuestion.leaveLabel}
          </Button>
          <Button onPress={guard.stay}>{t('form.leave.stay')}</Button>
        </>
      )}
    >
      <p>{leaveQuestion.text}</p>
    </LazyDialog>
  );
}

export function VersionConflictDialog({
  conflict,
  name,
  dirty,
  onDismiss,
  onReload,
}: {
  conflict: { saved: boolean } | null;
  name: string;
  dirty: boolean;
  onDismiss: () => void;
  onReload: () => void;
}) {
  const { t } = useTranslation('models');
  return (
    <LazyDialog
      isOpen={conflict !== null}
      onOpenChange={(open) => !open && onDismiss()}
      role="alertdialog"
      title={t('conflict.title')}
      closeLabel={t('common.close')}
      actions={(close) => (
        <>
          <Button variant="secondary" onPress={close}>
            {t('conflict.back')}
          </Button>
          <Button onPress={onReload}>{t('conflict.reload')}</Button>
        </>
      )}
    >
      <p>{conflict?.saved ? t('conflict.savedText', { name }) : t('conflict.text', { name })}</p>
      {dirty ? <p>{t('conflict.lostText')}</p> : null}
    </LazyDialog>
  );
}
