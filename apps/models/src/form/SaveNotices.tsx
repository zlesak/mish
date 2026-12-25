// What the form says above its fields about the save: the processing on its way, a failed publish, the version just
// read, and why a save did not work.
import { useEffect, useRef } from 'react';
import { isApiError, isServerFault } from '@mish/api-client';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { Progress } from '@mish/ui/progress';
import { revealNotice } from '@mish/ui/save-bar';
import { useProblemText } from '../common/problem';
import type { SaveState } from './saveState';

export function SaveNotices({
  state,
  reloaded,
  published,
  publishUnknown,
  allSaved,
  onReload,
}: {
  state: SaveState;
  /** This form started from the version just read by "Načíst aktuální verzi". */
  reloaded: boolean;
  published: boolean;
  publishUnknown: boolean;
  allSaved: boolean;
  onReload: () => void;
}) {
  const { t } = useTranslation('models');
  const problemText = useProblemText();
  const { error, publishError, filesFailed, loadedNotice, reload } = state;
  const operation = state.saving?.operation;
  // The focus (WCAG 2.4.3): the notice about the version just read.
  const loadedNoticeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (reloaded) loadedNoticeRef.current?.focus();
  }, [reloaded]);
  const goneFiles = (error as { files?: string } | null)?.files;
  const saveCode = isApiError(error) ? error.code : '';
  const saveUnknown = saveCode === 'SAVE_UNKNOWN';
  /** The title says no more than the text: a create without a known result may have been stored too. */
  const resultUnknown = saveUnknown || saveCode === 'CREATE_UNKNOWN';
  const createProblem =
    saveCode === 'CREATE_UNKNOWN'
      ? t('form.createUnknown.text')
      : saveCode === 'CREATE_STALE'
        ? t('form.createStale.text')
        : undefined;
  return (
    <>
      {operation ? (
        <Progress
          label={t('form.processing')}
          value={operation.progress?.percent ?? 0}
          showLabel
          announcement={(percent) => t('form.processingAnnounce', { percent })}
        />
      ) : null}
      {/* Not next to "could not be saved": the two titles would contradict each other. */}
      {publishError && !error && !published ? (
        <div ref={revealNotice}>
          {isApiError(publishError.error) && publishError.error.status === 403 ? (
            // #657: the model changed owners meanwhile: nothing about a draft or another try.
            <Notification tone="danger" title={t('form.forbidden.title')}>
              <p>{problemText(publishError.error)}</p>
              {publishError.edited ? <p>{t('form.forbidden.saved')}</p> : null}
            </Notification>
          ) : (
            <Notification
              tone="warning"
              title={publishUnknown ? t('form.publishUnknown.title') : t('form.publishFailed.title')}
            >
              {publishError.error ? <p>{problemText(publishError.error)}</p> : null}
              {allSaved ? (publishUnknown ? t('form.publishUnknown.text') : t('form.publishFailed.text')) : null}
            </Notification>
          )}
        </div>
      ) : null}
      {reload.failure ? (
        <ReloadFailed failure={reload.failure} isPending={reload.pending} onRetry={onReload} />
      ) : loadedNotice ? (
        <div ref={loadedNoticeRef} tabIndex={-1}>
          {/* Focused instead of announced: read once. */}
          <Notification tone="info" live="off" title={t('form.reloaded.title')}>
            {t('form.reloaded.text')}
          </Notification>
        </div>
      ) : null}
      {error ? (
        <div ref={revealNotice}>
          <Notification
            tone="danger"
            title={
              resultUnknown
                ? t('form.left.saveUnknown')
                : filesFailed
                  ? t('form.left.filesFailed')
                  : t('form.saveFailed')
            }
          >
            {createProblem
              ? createProblem
              : goneFiles !== undefined
                ? goneFiles
                  ? t('form.fileGone.text', { files: goneFiles })
                  : t('form.fileGone.unnamed')
                : saveUnknown
                  ? isServerFault(error)
                    ? t('common:saveServerFault')
                    : t('form.saveUnknown.text')
                  : saveCode === '' && (error as { code?: string }).code === 'PICTURE_FAILED'
                    ? (error as { quota?: boolean }).quota
                      ? t('form.picture.quota')
                      : t('form.picture.onlyFailed')
                    : isApiError(error) && error.code === 'NOT_SAVED'
                      ? t('form.notSaved.text')
                      : problemText(error)}
          </Notification>
        </div>
      ) : null}
    </>
  );
}

/**
 * #590: the current version could not be read. The notice takes the focus, again after each failed "Zkusit znovu",
 * whose button stays and keeps the focus while pending (#638).
 */
function ReloadFailed({
  failure,
  isPending,
  onRetry,
}: {
  failure: { error: unknown };
  isPending: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation('models');
  const problemText = useProblemText();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, [failure]);
  return (
    <div ref={ref} tabIndex={-1}>
      <Notification
        tone="danger"
        live="off"
        title={t('detail.error')}
        action={
          <Button variant="secondary" isPending={isPending} pendingLabel={t('detail.loading')} onPress={onRetry}>
            {t('common.retry')}
          </Button>
        }
      >
        {problemText(failure.error)}
      </Notification>
    </div>
  );
}
