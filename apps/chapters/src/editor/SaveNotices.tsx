// What the editor says about a save that did not go through: a failed publish of the saved chapter, what blocks the save
// and what the last write failed with.
import type { RefObject } from 'react';
import { isApiError, isServerFault } from '@mish/api-client';
import { useTranslation } from '@mish/i18n';
import { Notification } from '@mish/ui/notification';
import { revealNotice } from '@mish/ui/save-bar';
import type { PublishFailure } from '../access/publish-choice';
import { useProblemText } from '../common/problem';
import type { SaveFailure } from './saveState';
import styles from './Editor.module.css';

/** 413 on save: the request was over the limit (the gateway's answer, whatever its code): the chapter is too large. */
const tooLargeOnSave = (error: unknown) => isApiError(error) && error.status === 413;
/**
 * 403 on saving a stored chapter: the right to edit it is gone (ADR 0010 R106, T-B7-15: a co-author whose right was
 * taken away, or a chapter that changed hands). The form keeps the text, so the sentence says so.
 */
const forbiddenOnSave = (error: unknown) => isApiError(error) && error.status === 403;

export interface SaveNoticesProps {
  editing: boolean;
  publishFailure: PublishFailure | undefined;
  blocked: boolean;
  /** Pictures a press lost, so it sent nothing. */
  picturesLost: number;
  /** The sentences of what blocks the save. */
  findings: readonly string[];
  failure: SaveFailure | null;
  publishFailedRef: RefObject<HTMLDivElement | null>;
  blockedRef: RefObject<HTMLDivElement | null>;
}

export function SaveNotices(props: SaveNoticesProps) {
  const { editing, publishFailure, blocked, picturesLost, findings, failure, publishFailedRef, blockedRef } = props;
  const { t } = useTranslation('chapters');
  const problemText = useProblemText();
  const saveError = failure?.error ?? null;
  const failedDelete = failure !== null && failure.of !== 'save';
  const saveCode = isApiError(saveError) ? saveError.code : '';
  const saveUnknown = saveCode === 'SAVE_UNKNOWN';
  const createProblem =
    saveCode === 'CREATE_UNKNOWN'
      ? t('editor.createUnknown.text')
      : saveCode === 'CREATE_STALE'
        ? t('editor.createStale.text')
        : undefined;
  return (
    <>
      {publishFailure ? (
        <div ref={publishFailedRef} tabIndex={-1}>
          {/* Focused instead of announced: as an alert it would be read a second time. */}
          <Notification tone="warning" live="off" title={t('editor.publishFailed.title')}>
            {publishFailure.problem ?? t('editor.publishFailed.text')}
          </Notification>
        </div>
      ) : null}

      {picturesLost > 0 ? (
        <div ref={blockedRef} tabIndex={-1} className={styles.blocked}>
          <Notification tone="danger" title={t('editor.picturesLost.title')}>
            {t('editor.picturesLost.text', { count: picturesLost })}
          </Notification>
        </div>
      ) : null}

      {/* #638: a delete that failed after a refused save is said too; what refused the save still holds. */}
      {blocked && (findings.length > 0 || (saveError && !failedDelete)) ? (
        <div ref={blockedRef} tabIndex={-1} className={styles.blocked}>
          <Notification tone="danger" title={t('editor.blocked.title')}>
            {findings.length > 0 ? findings.join(' ') : t('editor.blocked.text')}
          </Notification>
        </div>
      ) : null}
      {saveError && (!blocked || failedDelete) ? (
        <div ref={revealNotice}>
          <Notification
            tone="danger"
            title={
              failure?.of === 'delete-unknown'
                ? t('editor.left.deleteUnknown')
                : failedDelete
                  ? t('editor.deleteFailed')
                  : saveUnknown || saveCode === 'CREATE_UNKNOWN'
                    ? t('editor.left.saveUnknown')
                    : t('editor.saveFailed')
            }
          >
            {failure?.of === 'delete-unknown'
              ? t('editor.deleteUnknown.text')
              : createProblem
                ? createProblem
                : saveUnknown
                  ? isServerFault(saveError)
                    ? t('common:saveServerFault')
                    : t('editor.saveUnknown.text')
                  : isApiError(saveError) && saveError.code === 'NOT_SAVED'
                    ? t('editor.notSaved.text')
                    : tooLargeOnSave(saveError)
                      ? t('editor.findings.DOCUMENT_TOO_LARGE')
                      : editing && !failedDelete && forbiddenOnSave(saveError)
                        ? t('editor.saveForbidden')
                        : problemText(saveError)}
          </Notification>
        </div>
      ) : null}
    </>
  );
}
