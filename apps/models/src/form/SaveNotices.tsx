// What the form says above its fields about the save: the processing on its way, a failed publish, the version just
// read, and why a save did not work.
import { useEffect, useRef, type Ref } from 'react';
import { isApiError, isServerFault } from '@mish/api-client';
import { useTranslation, type TFunction } from '@mish/i18n';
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
  const { error, publishError, filesFailed, loadedNotice, reload } = state;
  const operation = state.saving?.operation;
  // The focus (WCAG 2.4.3): the notice about the version just read.
  const loadedNoticeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (reloaded) loadedNoticeRef.current?.focus();
  }, [reloaded]);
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
        <PublishFailed failure={publishError} publishUnknown={publishUnknown} allSaved={allSaved} />
      ) : null}
      {reload.failure ? (
        <ReloadFailed failure={reload.failure} isPending={reload.pending} onRetry={onReload} />
      ) : loadedNotice ? (
        <ReloadedNotice ref={loadedNoticeRef} />
      ) : null}
      {error ? <SaveFailed error={error} filesFailed={filesFailed} /> : null}
    </>
  );
}

/** The model was saved, or may have been, and its publish was not. */
function PublishFailed({
  failure,
  publishUnknown,
  allSaved,
}: {
  failure: NonNullable<SaveState['publishError']>;
  publishUnknown: boolean;
  allSaved: boolean;
}) {
  const { t } = useTranslation('models');
  const problemText = useProblemText();
  return (
    <div ref={revealNotice}>
      {isApiError(failure.error) && failure.error.status === 403 ? (
        // #657: the model changed owners meanwhile: nothing about a draft or another try.
        <Notification tone="danger" title={t('form.forbidden.title')}>
          <p>{problemText(failure.error)}</p>
          {failure.edited ? <p>{t('form.forbidden.saved')}</p> : null}
        </Notification>
      ) : (
        <Notification
          tone="warning"
          title={publishUnknown ? t('form.publishUnknown.title') : t('form.publishFailed.title')}
        >
          {failure.error ? <p>{problemText(failure.error)}</p> : null}
          {allSaved ? (publishUnknown ? t('form.publishUnknown.text') : t('form.publishFailed.text')) : null}
        </Notification>
      )}
    </div>
  );
}

/** The form started from the version just read. */
function ReloadedNotice({ ref }: { ref: Ref<HTMLDivElement> }) {
  const { t } = useTranslation('models');
  return (
    <div ref={ref} tabIndex={-1}>
      {/* Focused instead of announced: read once. */}
      <Notification tone="info" live="off" title={t('form.reloaded.title')}>
        {t('form.reloaded.text')}
      </Notification>
    </div>
  );
}

const codeOf = (error: unknown) => (isApiError(error) ? error.code : '');

/** The title says no more than the text: a create without a known result may have been stored too. */
function failureTitle(t: TFunction<'models'>, code: string, filesFailed: unknown): string {
  if (code === 'SAVE_UNKNOWN' || code === 'CREATE_UNKNOWN') return t('form.left.saveUnknown');
  return filesFailed ? t('form.left.filesFailed') : t('form.saveFailed');
}

/** Why the save did not work. */
function failureText(t: TFunction<'models'>, problemText: ReturnType<typeof useProblemText>, error: unknown) {
  const code = codeOf(error);
  if (code === 'CREATE_UNKNOWN') return t('form.createUnknown.text');
  if (code === 'CREATE_STALE') return t('form.createStale.text');
  const goneFiles = (error as { files?: string }).files;
  if (goneFiles !== undefined)
    return goneFiles ? t('form.fileGone.text', { files: goneFiles }) : t('form.fileGone.unnamed');
  if (code === 'SAVE_UNKNOWN') return isServerFault(error) ? t('common:saveServerFault') : t('form.saveUnknown.text');
  if (code === 'PICTURE_FAILED')
    return (error as { quota?: boolean }).quota ? t('form.picture.quota') : t('form.picture.onlyFailed');
  return code === 'NOT_SAVED' ? t('form.notSaved.text') : problemText(error);
}

function SaveFailed({ error, filesFailed }: { error: unknown; filesFailed: unknown }) {
  const { t } = useTranslation('models');
  const problemText = useProblemText();
  return (
    <div ref={revealNotice}>
      <Notification tone="danger" title={failureTitle(t, codeOf(error), filesFailed)}>
        {failureText(t, problemText, error)}
      </Notification>
    </div>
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
