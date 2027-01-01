import { useState } from 'react';
import { failureOutcome, isApiError, useAction } from '@mish/api-client';
import { unpublishChapter, type Chapter } from '@mish/api-client/chapters';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { useIsOpen } from '@mish/ui/leave-guard';
import { LazyDialog } from '@mish/ui/notification';
import { showToast } from '@mish/ui/toast';
import { useProblemText } from '../common/problem';

export interface UnpublishChapterDialogProps {
  chapter: Chapter;
  /** The form holds changes that are not saved; they stay in it. */
  dirty: boolean;
  onClose: () => void;
  /** The chapter is a draft now: its new version. */
  onUnpublished: (chapter: Chapter) => void;
  /** Somebody saved the chapter meanwhile. */
  onConflict: () => void;
}

/** "Zrušit publikování": what students lose and what stays, then the request. */
export default function UnpublishChapterDialog(props: UnpublishChapterDialogProps) {
  const { chapter, dirty, onClose, onUnpublished, onConflict } = props;
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  const isOpen = useIsOpen();
  const request = useAction();
  const [failed, setFailed] = useState<{ error: unknown } | null>(null);
  const name = chapter.name ?? '';

  const send = async () => {
    setFailed(null);
    try {
      onUnpublished(await unpublishChapter(chapter.id!, { version: chapter.version ?? 1 }));
      showToast({ tone: 'success', title: t('editor.unpublish.done'), description: name });
    } catch (error) {
      if (!isOpen()) {
        const title =
          failureOutcome(error) === 'unanswered' ? t('editor.unpublish.unknown') : t('editor.unpublish.failed');
        showToast({ tone: 'warning', title, description: name });
      } else if (isApiError(error) && error.code === 'VERSION_CONFLICT') onConflict();
      else setFailed({ error });
    }
  };

  return (
    <LazyDialog
      isOpen
      onOpenChange={(open) => (open ? undefined : onClose())}
      role="alertdialog"
      title={t('editor.unpublish.title')}
      closeLabel={t('editor.unpublish.back')}
      actions={(close) => (
        <>
          <Button variant="secondary" onPress={close}>
            {t('editor.unpublish.back')}
          </Button>
          <Button
            isPending={request.pending !== null}
            pendingLabel={t('editor.unpublish.pending')}
            onPress={() => void request.run(send)}
          >
            {t('editor.unpublish.confirm')}
          </Button>
        </>
      )}
    >
      <p>{t('editor.unpublish.text', { name })}</p>
      {dirty ? <p>{t('editor.unpublish.unsaved')}</p> : null}
      {failed ? (
        <p role="alert">
          {failureOutcome(failed.error) === 'unanswered' ? t('editor.unpublish.unknown') : problemText(failed.error)}
        </p>
      ) : null}
    </LazyDialog>
  );
}
