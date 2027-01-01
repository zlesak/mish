import { useState } from 'react';
import { answerWithin, failureOutcome, isApiError, useAction } from '@mish/api-client';
import { getChapter, unpublishChapter, type Chapter } from '@mish/api-client/chapters';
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
  onConflict: (error: unknown) => void;
  /** No answer and the chapter does not show it: the next save reads it first. */
  onUnknown: () => void;
  /** Runs the request with no save beside it. */
  alone: (request: () => Promise<void>) => Promise<void>;
}

/** "Zrušit publikování": what students lose and what stays, then the request. */
export default function UnpublishChapterDialog(props: UnpublishChapterDialogProps) {
  const { chapter, dirty, onClose, onUnpublished, onConflict, onUnknown, alone } = props;
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  const isOpen = useIsOpen();
  const request = useAction();
  const pending = request.pending !== null;
  const [failed, setFailed] = useState<{ error: unknown } | null>(null);
  const name = chapter.name ?? '';
  const version = chapter.version ?? 1;

  const done = (draft: Chapter) => {
    onUnpublished(draft);
    showToast({ tone: 'success', title: t('editor.unpublish.done'), description: name });
  };

  /** Said in the dialog, or by a message once the editor was left. */
  const fail = (error: unknown) => {
    if (isOpen()) return setFailed({ error });
    const title = failureOutcome(error) === 'unanswered' ? t('editor.unpublish.unknown') : t('editor.unpublish.failed');
    showToast({ tone: 'warning', title, description: name });
  };

  const send = async () => {
    setFailed(null);
    try {
      done(await answerWithin(unpublishChapter(chapter.id!, { version })));
    } catch (error) {
      const conflict = isApiError(error) && error.code === 'VERSION_CONFLICT';
      if (!conflict && failureOutcome(error) !== 'unanswered') return fail(error);
      // Without an answer, or refused as changed (an earlier press may have done it): the chapter says what is so.
      // eslint-disable-next-line mish/no-dropped-rejection -- not read is "unknown" below
      const found = await answerWithin(getChapter(chapter.id!)).catch(() => undefined);
      if (found?.state === 'draft' && found.version === version + 1) return done(found);
      if (isOpen() && (conflict || (found && found.version !== version))) return onConflict(error);
      onUnknown();
      fail(error);
    }
  };

  return (
    <LazyDialog
      isOpen
      // Not while the request is on its way: its end is said here, and no save goes beside it.
      onOpenChange={(open) => (open || pending ? undefined : onClose())}
      isCloseDisabled={pending}
      role="alertdialog"
      title={t('editor.unpublish.title')}
      closeLabel={t('editor.unpublish.back')}
      actions={(close) => (
        <>
          <Button variant="secondary" isDisabled={pending} onPress={close}>
            {t('editor.unpublish.back')}
          </Button>
          <Button
            isPending={pending}
            pendingLabel={t('editor.unpublish.pending')}
            onPress={() => void request.run(() => alone(send))}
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
